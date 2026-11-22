import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireUser: vi.fn(),
  extractFromScreenshots: vi.fn(),
  getAccounts: vi.fn(),
  getSymbolsByAccount: vi.fn(),
  getLastUsedAccountId: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("@/lib/import/extract", () => ({
  extractFromScreenshots: mocks.extractFromScreenshots,
  extractFromReport: vi.fn(),
}));
vi.mock("@/lib/data", () => ({
  getAccounts: mocks.getAccounts,
  getSymbolsByAccount: mocks.getSymbolsByAccount,
  getLastUsedAccountId: mocks.getLastUsedAccountId,
}));

import { bacaScreenshot } from "@/app/(app)/impor/actions";
import { AiUnavailableError } from "@/lib/groq";

function screenshotForm() {
  const form = new FormData();
  form.append("images", new File(["fake screenshot"], "history.png", { type: "image/png" }));
  return form;
}

describe("screenshot read failures", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireUser.mockResolvedValue({ user: { id: "test-user" }, supabase: {} });
    mocks.extractFromScreenshots.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    // Provider errors must return before account suggestion makes database queries.
    expect(mocks.requireUser).toHaveBeenCalledOnce();
    expect(mocks.extractFromScreenshots).toHaveBeenCalledOnce();
    expect(mocks.getAccounts).not.toHaveBeenCalled();
    expect(mocks.getSymbolsByAccount).not.toHaveBeenCalled();
    expect(mocks.getLastUsedAccountId).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("sends screenshots to OCR for an unknown service failure, without blaming their clarity", async () => {
    mocks.extractFromScreenshots.mockRejectedValueOnce(new Error("Unexpected provider response"));

    const result = await bacaScreenshot(screenshotForm());

    expect(result).toMatchObject({ ok: false, useOcr: true });
    if (result.ok) throw new Error("Expected a failed read");
    expect(result.error).toMatch(/layanan/i);
    expect(result.error).toMatch(/MT5/i);
    expect(result.error).not.toMatch(/lebih jelas/i);
    expect(mocks.extractFromScreenshots).toHaveBeenCalledWith(
      [{ mimeType: "image/png", base64: Buffer.from("fake screenshot").toString("base64") }],
      null,
    );
  });

  it("passes the account currency picked in the upload screen to the reader", async () => {
    mocks.extractFromScreenshots.mockRejectedValueOnce(new Error("stop after the call"));
    const form = screenshotForm();
    form.append("accountCurrency", "IDR");
    await bacaScreenshot(form);
    expect(mocks.extractFromScreenshots).toHaveBeenCalledWith(expect.any(Array), "IDR");
  });

  it("falls back to OCR when no API key is configured", async () => {
    mocks.extractFromScreenshots.mockRejectedValueOnce(new AiUnavailableError("not_configured", "Missing GROQ_API_KEY"));

    const result = await bacaScreenshot(screenshotForm());
    expect(result).toMatchObject({ ok: false, useOcr: true });
    expect(result).not.toHaveProperty("retryAfterSec");
  });

  it("keeps the provider's short rate-limit wait and falls back to OCR", async () => {
    mocks.extractFromScreenshots.mockRejectedValueOnce(new AiUnavailableError("rate_limited", "429", { retryAfterSec: 38 }));

    await expect(bacaScreenshot(screenshotForm())).resolves.toEqual({
      ok: false,
      useOcr: true,
      error: "AI sedang dibatasi sementara. Coba lagi dalam 38 detik.",
      retryAfterSec: 38,
    });
  });

  it("says when the daily allowance recovers and falls back to OCR", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T05:00:00Z"));
    mocks.extractFromScreenshots.mockRejectedValueOnce(new AiUnavailableError("rate_limited", "429", { daily: true, retryAfterSec: 7200 }));

    await expect(bacaScreenshot(screenshotForm())).resolves.toEqual({
      ok: false,
      useOcr: true,
      error: "Jatah AI gratis hari ini sudah habis. Pulih sekitar jam 14:00 WIB. Laporan dari email broker atau file MT5 PC tetap bisa diimpor tanpa AI.",
      retryAfterSec: 7200,
    });
  });
});
