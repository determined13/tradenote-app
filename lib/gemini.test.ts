import { beforeEach, describe, expect, it, vi } from "vitest";

// Each model name maps to a queue of outcomes: an Error to throw or a string to return.
const outcomes = new Map<string, (Error | string)[]>();
const calls: string[] = [];

vi.mock("@google/generative-ai", () => ({
  GoogleGenerativeAI: class {
    getGenerativeModel({ model }: { model: string }) {
      return {
        generateContent: async () => {
          calls.push(model);
          const next = outcomes.get(model)?.shift() ?? new Error("no outcome set");
          if (next instanceof Error) throw next;
          return { response: { text: () => next } };
        },
      };
    }
  },
}));

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });
const busy = () => httpError(503, "[503 ] This model is currently experiencing high demand.");
const quota = () => httpError(429, "[429 ] You exceeded your current quota");
// What Google sends: which limit was hit, and when to retry.
const limited = (quotaId: string, retryDelay: string) =>
  Object.assign(httpError(429, "[429 ] You exceeded your current quota"), {
    errorDetails: [
      { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId }] },
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay },
    ],
  });
const perDay = (delay = "53500s") => limited("GenerateRequestsPerDayPerProjectPerModel-FreeTier", delay);
const perMinute = (delay = "37.4s") => limited("GenerateRequestsPerMinutePerProjectPerModel-FreeTier", delay);

describe("generateJSON model fallback", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    outcomes.clear();
    calls.length = 0;
    process.env.GEMINI_API_KEY = "test";
    delete process.env.GEMINI_MODEL;
  });

  it("uses the first model when it answers", async () => {
    outcomes.set("gemini-3.5-flash", ['{"ok":1}']);
    const { generateJSON } = await import("./gemini");
    await expect(generateJSON("hi")).resolves.toEqual({ ok: 1 });
    expect(calls).toEqual(["gemini-3.5-flash"]);
  });

  it("retries a busy model once, then moves on", async () => {
    outcomes.set("gemini-3.5-flash", [busy(), busy()]);
    outcomes.set("gemini-3.6-flash", [busy(), '{"ok":2}']);
    const { generateJSON } = await import("./gemini");
    await expect(generateJSON("hi")).resolves.toEqual({ ok: 2 });
    expect(calls).toEqual(["gemini-3.5-flash", "gemini-3.5-flash", "gemini-3.6-flash", "gemini-3.6-flash"]);
  });

  it("skips a model whose quota is used up without retrying it", async () => {
    outcomes.set("gemini-3.5-flash", [quota()]);
    outcomes.set("gemini-3.6-flash", ['{"ok":3}']);
    const { generateJSON } = await import("./gemini");
    await expect(generateJSON("hi")).resolves.toEqual({ ok: 3 });
    expect(calls).toEqual(["gemini-3.5-flash", "gemini-3.6-flash"]);
  });

  it("throws GeminiQuotaError when every model is out of quota", async () => {
    for (const m of ["gemini-3.5-flash", "gemini-3.6-flash"]) outcomes.set(m, [quota()]);
    const { generateJSON, GeminiQuotaError } = await import("./gemini");
    await expect(generateJSON("hi")).rejects.toBeInstanceOf(GeminiQuotaError);
    expect(calls).toEqual(["gemini-3.5-flash", "gemini-3.6-flash"]);
  });

  it("tells the daily limit from the per-minute limit", async () => {
    outcomes.set("gemini-3.5-flash", [perMinute("37.4s")]);
    outcomes.set("gemini-3.6-flash", [perDay("53500s")]);
    const { generateJSON } = await import("./gemini");
    await expect(generateJSON("hi")).rejects.toMatchObject({ name: "GeminiQuotaError", daily: false, retryAfterSec: 38 });

    outcomes.set("gemini-3.5-flash", [perDay("50000s")]);
    outcomes.set("gemini-3.6-flash", [perDay("53500s")]);
    await expect(generateJSON("hi")).rejects.toMatchObject({ daily: true, retryAfterSec: 50000 });
  });

  it("moves on after a timeout or a retired model", async () => {
    outcomes.set("gemini-3.5-flash", [new Error("Request aborted when fetching")]);
    outcomes.set("gemini-3.6-flash", ['{"ok":4}']);
    const { generateJSON } = await import("./gemini");
    await expect(generateJSON("hi")).resolves.toEqual({ ok: 4 });

    outcomes.set("gemini-3.5-flash", [httpError(404, "model is no longer available")]);
    outcomes.set("gemini-3.6-flash", ['{"ok":5}']);
    await expect(generateJSON("hi")).resolves.toEqual({ ok: 5 });
  });

  it("does not try other models for a bad request", async () => {
    outcomes.set("gemini-3.5-flash", [httpError(400, "API key not valid")]);
    const { generateJSON } = await import("./gemini");
    await expect(generateJSON("hi")).rejects.toThrow("API key not valid");
    expect(calls).toEqual(["gemini-3.5-flash"]);
  });

  it("uses only GEMINI_MODEL when set", async () => {
    process.env.GEMINI_MODEL = "gemini-custom";
    outcomes.set("gemini-custom", [busy(), busy()]);
    const { generateJSON } = await import("./gemini");
    await expect(generateJSON("hi")).rejects.toThrow("high demand");
    expect(calls).toEqual(["gemini-custom", "gemini-custom"]);
  });
});
