import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailableError, generateJSON, parseJsonAnswer } from "./groq";

const answer = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const failure = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { message, type: "x" } }), { status, headers });

describe("generateJSON (Groq)", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    process.env.GROQ_API_KEY = "test-key";
    delete process.env.GROQ_VISION_MODEL;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("never calls the network without an API key", async () => {
    delete process.env.GROQ_API_KEY;
    await expect(generateJSON("hi")).rejects.toMatchObject({ name: "AiUnavailableError", reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends images as data URLs to the OpenAI-compatible endpoint and parses the JSON", async () => {
    fetchMock.mockResolvedValueOnce(answer('{"trades":[]}'));
    await expect(generateJSON("read", { images: [{ mimeType: "image/jpeg", base64: "QUJD" }] })).resolves.toEqual({ trades: [] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer test-key");
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: "qwen/qwen3.8-27b", response_format: { type: "json_object" } });
    expect(body.messages[0].content[1]).toEqual({ type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } });
  });

  it("uses GROQ_VISION_MODEL when set, and retries once without the reasoning option", async () => {
    process.env.GROQ_VISION_MODEL = "other/model";
    fetchMock.mockResolvedValueOnce(failure(400, "reasoning_format is not supported with this model")).mockResolvedValueOnce(answer('{"ok":1}'));
    await expect(generateJSON("hi")).resolves.toEqual({ ok: 1 });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toHaveProperty("reasoning_format", "hidden");
    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(second).not.toHaveProperty("reasoning_format");
    expect(second.model).toBe("other/model");
  });

  it("tells a per-minute limit from the daily one, without retrying", async () => {
    fetchMock.mockResolvedValueOnce(failure(429, "Rate limit reached on tokens per minute (TPM)", { "retry-after": "12.4" }));
    await expect(generateJSON("hi")).rejects.toMatchObject({ reason: "rate_limited", daily: false, retryAfterSec: 13 });
    fetchMock.mockResolvedValueOnce(failure(429, "Rate limit reached on tokens per day (TPD): Limit 200000", { "retry-after": "5400" }));
    await expect(generateJSON("hi")).rejects.toMatchObject({ reason: "rate_limited", daily: true, retryAfterSec: 5400 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports a rejected key, a server error, a network error and a non-JSON answer as unavailable", async () => {
    fetchMock.mockResolvedValueOnce(failure(401, "Invalid API Key"));
    await expect(generateJSON("hi")).rejects.toMatchObject({ reason: "not_configured" });
    fetchMock.mockResolvedValueOnce(failure(503, "down"));
    await expect(generateJSON("hi")).rejects.toMatchObject({ reason: "failed" });
    fetchMock.mockRejectedValueOnce(new Error("The operation was aborted due to timeout"));
    await expect(generateJSON("hi")).rejects.toBeInstanceOf(AiUnavailableError);
    fetchMock.mockResolvedValueOnce(answer("sorry, I cannot"));
    await expect(generateJSON("hi")).rejects.toMatchObject({ reason: "failed" });
  });
});

describe("parseJsonAnswer", () => {
  it("ignores thinking text and code fences around the object", () => {
    expect(parseJsonAnswer('<think>{"draft":1}</think>\n```json\n{"trades":[1]}\n```')).toEqual({ trades: [1] });
  });
});
