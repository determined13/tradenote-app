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
import { GeminiQuotaError } from "@/lib/gemini";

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

  it("reports depleted provider credits without encouraging another paid attempt", async () => {
    mocks.extractFromScreenshots.mockRejectedValueOnce(Object.assign(
      new Error("[402 Payment Required] Your prepayment credits are depleted"),
      { status: 402 },
    ));

    const result = await bacaScreenshot(screenshotForm());

    expect(result).toEqual({
      ok: false,
      error: "Kredit layanan pembacaan AI habis. Hubungi admin untuk memulihkannya. Sementara itu, impor file laporan MT5 tanpa AI.",
    });
    expect(mocks.extractFromScreenshots).toHaveBeenCalledWith([
      { mimeType: "image/png", base64: Buffer.from("fake screenshot").toString("base64") },
    ]);
  });

  it("does not blame screenshot clarity for an unknown service failure", async () => {
    mocks.extractFromScreenshots.mockRejectedValueOnce(new Error("Unexpected provider response"));

    const result = await bacaScreenshot(screenshotForm());

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("Expected a failed read");
    expect(result.error).toMatch(/layanan/i);
    expect(result.error).toMatch(/laporan MT5/i);
    expect(result.error).not.toMatch(/lebih jelas/i);
  });

  it("preserves the missing API key configuration message", async () => {
    mocks.extractFromScreenshots.mockRejectedValueOnce(new Error("Missing GEMINI_API_KEY in .env.local"));

    await expect(bacaScreenshot(screenshotForm())).resolves.toEqual({
      ok: false,
      error: "Layanan AI belum dikonfigurasi di server (GEMINI_API_KEY). Hubungi admin.",
    });
  });

  it("preserves the provider's per-minute quota cooldown", async () => {
    mocks.extractFromScreenshots.mockRejectedValueOnce(new GeminiQuotaError(false, 38));

    await expect(bacaScreenshot(screenshotForm())).resolves.toEqual({
      ok: false,
      error: "Terlalu banyak percobaan dalam semenit, jadi AI menolak sementara. Coba lagi dalam 38 detik.",
      retryAfterSec: 38,
    });
  });

  it("preserves the daily quota recovery message and cooldown", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T05:00:00Z"));
    mocks.extractFromScreenshots.mockRejectedValueOnce(new GeminiQuotaError(true, 7200));

    await expect(bacaScreenshot(screenshotForm())).resolves.toEqual({
      ok: false,
      error: "Kuota AI gratis hari ini sudah habis untuk semua model. Pulih sekitar jam 14:00 WIB. Sementara itu, laporan dari email broker atau file MT5 PC tetap bisa diimpor tanpa AI.",
      retryAfterSec: 7200,
    });
  });
});
