import "server-only";

import { GoogleGenerativeAI, type Part, type ResponseSchema } from "@google/generative-ai";

// Tried in order. If one is overloaded or times out, the next is used.
// Measured October 2026: 3.5-flash and 3.6-flash read an MT5 screenshot in
// 6–11s but sometimes answer 503 "high demand"; 3.8-flash took 50–90s.
// Set GEMINI_MODEL to use only one model.
const DEFAULT_MODELS = ["gemini-3.5-flash", "gemini-3.6-flash", "gemini-3.8-flash"];

/** Give up on one model after this long and try the next. */
const TIMEOUT_MS = 35_000;
/** A quick "busy" answer is retried once on the same model after this pause. */
const RETRY_DELAY_MS = 1_200;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let genAI: GoogleGenerativeAI | undefined;

function getGenAI() {
  if (!genAI) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("Missing GEMINI_API_KEY in .env.local");
    genAI = new GoogleGenerativeAI(apiKey);
  }
  return genAI;
}

function modelsToTry(model?: string) {
  if (model) return [model];
  return process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : DEFAULT_MODELS;
}

export type GeminiImage = { mimeType: string; base64: string };

type GenerateOptions = {
  /** Instructions that shape every answer, e.g. "You are a trading coach." */
  system?: string;
  /** Use exactly this model, with no fallback. */
  model?: string;
  temperature?: number;
  /** Images sent along with the prompt. */
  images?: GeminiImage[];
};

type JsonOptions = GenerateOptions & {
  /** Forces the answer into this shape (Gemini structured output). */
  schema?: ResponseSchema;
};

/** Overloaded, rate limited or server error: the model answered "busy". */
function isBusy(error: unknown) {
  const status = (error as { status?: number }).status;
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  return /high demand|overloaded|unavailable|fetch failed/i.test(String((error as Error)?.message));
}

function isTimeout(error: unknown) {
  return /abort|timeout|timed out/i.test(String((error as Error)?.message));
}

/** 429 for a used-up quota (for example the free tier's daily limit): waiting seconds will not help. */
function isQuota(error: unknown) {
  return (error as { status?: number }).status === 429 && /quota/i.test(String((error as Error)?.message));
}

/** Thrown when every model refused because the API key's quota is used up. */
export class GeminiQuotaError extends Error {
  constructor() {
    super("Gemini quota exceeded for all models");
    this.name = "GeminiQuotaError";
  }
}

async function generate(prompt: string, options: JsonOptions, json: boolean) {
  const parts: Part[] = [
    ...(options.images ?? []).map((image) => ({ inlineData: { mimeType: image.mimeType, data: image.base64 } })),
    { text: prompt },
  ];

  let lastError: unknown;
  let allQuota = true;
  for (const model of modelsToTry(options.model)) {
    const client = getGenAI().getGenerativeModel({
      model,
      systemInstruction: options.system,
      generationConfig: {
        temperature: options.temperature,
        ...(json && { responseMimeType: "application/json", responseSchema: options.schema }),
      },
    });

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const result = await client.generateContent(parts, { timeout: TIMEOUT_MS });
        return result.response.text();
      } catch (error) {
        lastError = error;
        const message = String((error as Error)?.message).slice(0, 160);
        if (isQuota(error)) {
          console.warn(`Gemini ${model} quota used up, trying next model`);
          break;
        }
        allQuota = false;
        if (isBusy(error) && attempt === 1) {
          console.warn(`Gemini ${model} busy, retrying:`, message);
          await sleep(RETRY_DELAY_MS);
          continue;
        }
        // 404: the model was retired; the next one may still exist.
        if (isBusy(error) || isTimeout(error) || (error as { status?: number }).status === 404) {
          console.warn(`Gemini ${model} unavailable, trying next model:`, message);
          break;
        }
        throw error; // bad request, bad key, blocked content: another model will not help
      }
    }
  }
  throw allQuota ? new GeminiQuotaError() : lastError;
}

/** Ask Gemini and get plain text back. */
export async function generateText(prompt: string, options: GenerateOptions = {}) {
  return generate(prompt, options, false);
}

/**
 * Ask Gemini for JSON and get it parsed. Pass `schema` to force the shape.
 * The result is not validated, so check it (for example with zod).
 */
export async function generateJSON<T = unknown>(prompt: string, options: JsonOptions = {}) {
  const text = await generate(prompt, options, true);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Gemini did not return valid JSON: ${text.slice(0, 200)}`);
  }
}
