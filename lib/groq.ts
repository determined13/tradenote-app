import "server-only";

// Groq's OpenAI-compatible API, used on its free plan (no payment method on
// the account, so nothing can be charged). When the key is missing, a limit is
// hit or the service fails, AiUnavailableError tells the caller to fall back
// to the local OCR reader instead of retrying.

const ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
/** Groq's vision model as of November 2026. Override with GROQ_VISION_MODEL when Groq retires it. */
const DEFAULT_MODEL = "qwen/qwen3.8-27b";
/** One answer may take this long; the browser then reads the screenshots with OCR. */
const TIMEOUT_MS = 45_000;

export type AiImage = { mimeType: string; base64: string };

export type AiUnavailableReason = "not_configured" | "rate_limited" | "failed";

/** The AI cannot answer right now. Never retried here: the caller falls back to OCR. */
export class AiUnavailableError extends Error {
  readonly reason: AiUnavailableReason;
  /** For a rate limit: true when the daily limit was hit, not the per-minute one. */
  readonly daily: boolean;
  /** Seconds until Groq accepts requests again, when it says. */
  readonly retryAfterSec: number | null;

  constructor(reason: AiUnavailableReason, message: string, { daily = false, retryAfterSec = null as number | null } = {}) {
    super(message);
    this.name = "AiUnavailableError";
    this.reason = reason;
    this.daily = daily;
    this.retryAfterSec = retryAfterSec;
  }
}

type Options = {
  /** Images sent along with the prompt (the vision model accepts at most 3). */
  images?: AiImage[];
  temperature?: number;
};

type Body = Record<string, unknown>;

async function post(apiKey: string, body: Body): Promise<Response> {
  try {
    return await fetch(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new AiUnavailableError("failed", `Groq request failed: ${String((error as Error)?.message).slice(0, 160)}`);
  }
}

/** Groq's error message, without ever echoing the request. */
async function errorMessage(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { error?: { message?: unknown } };
    return String(data?.error?.message ?? "").slice(0, 300);
  } catch {
    return "";
  }
}

/** The JSON object in a model answer, ignoring thinking text or code fences around it. */
export function parseJsonAnswer(text: string): unknown {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in answer");
  return JSON.parse(cleaned.slice(start, end + 1));
}

/**
 * Ask Groq for a JSON object. The prompt must describe the shape; the result
 * is not validated, so check it (for example with zod).
 */
export async function generateJSON<T = unknown>(prompt: string, options: Options = {}): Promise<T> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new AiUnavailableError("not_configured", "Missing GROQ_API_KEY");

  const body: Body = {
    model: process.env.GROQ_VISION_MODEL?.trim() || DEFAULT_MODEL,
    temperature: options.temperature ?? 0,
    response_format: { type: "json_object" },
    // The default model can think out loud; only the JSON answer is wanted.
    reasoning_format: "hidden",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          ...(options.images ?? []).map((image) => ({
            type: "image_url",
            image_url: { url: `data:${image.mimeType};base64,${image.base64}` },
          })),
        ],
      },
    ],
  };

  let response = await post(apiKey, body);
  if (response.status === 400) {
    // A model without reasoning rejects the reasoning option: ask once more without it.
    const message = await errorMessage(response);
    if (!/reasoning/i.test(message)) throw new AiUnavailableError("failed", `Groq 400: ${message}`);
    const { reasoning_format: _unused, ...plain } = body;
    void _unused;
    response = await post(apiKey, plain);
  }

  if (response.status === 429) {
    const message = await errorMessage(response);
    const header = Number(response.headers.get("retry-after"));
    const retryAfterSec = Number.isFinite(header) && header > 0 ? Math.ceil(header) : null;
    const daily = /per day|\b[RT]PD\b/i.test(message) || (retryAfterSec ?? 0) > 3600;
    throw new AiUnavailableError("rate_limited", `Groq rate limit: ${message}`, { daily, retryAfterSec });
  }
  if (response.status === 401 || response.status === 403) {
    throw new AiUnavailableError("not_configured", `Groq rejected the API key (${response.status})`);
  }
  if (!response.ok) {
    throw new AiUnavailableError("failed", `Groq ${response.status}: ${await errorMessage(response)}`);
  }

  try {
    const data = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
    return parseJsonAnswer(String(data.choices?.[0]?.message?.content ?? "")) as T;
  } catch {
    throw new AiUnavailableError("failed", "Groq did not return valid JSON");
  }
}
