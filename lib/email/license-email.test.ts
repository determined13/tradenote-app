import { afterEach, describe, expect, it, vi } from "vitest";
import { buildLicenseEmail, sendLicenseEmail } from "./license-email";

const email = { to: "budi@x.id", licenseKey: "TN-AAAA-BBBB-CCCC-DDDD", product: "Jurnal <Pro>", licenseId: "lic-1" };
const env = { RESEND_API_KEY: "re_test", EMAIL_FROM: "TradeNote <lisensi@tradenote.test>", APP_URL: "https://app.tradenote.test/" };

afterEach(() => vi.unstubAllGlobals());

describe("buildLicenseEmail", () => {
  it("includes the key, the buyer email and the login link", () => {
    const { subject, text, html } = buildLicenseEmail(email, env.APP_URL);
    expect(subject).toBe("License key TradeNote kamu");
    expect(text).toContain("TN-AAAA-BBBB-CCCC-DDDD");
    expect(text).toContain("https://app.tradenote.test/masuk");
    expect(html).toContain("budi@x.id");
  });

  it("escapes product names from the payment platform", () => {
    const { html } = buildLicenseEmail(email, env.APP_URL);
    expect(html).toContain("Jurnal &lt;Pro&gt;");
    expect(html).not.toContain("<Pro>");
  });
});

describe("sendLicenseEmail", () => {
  it("refuses to send without configuration", async () => {
    expect(await sendLicenseEmail(email, {})).toMatchObject({ ok: false });
  });

  it("posts to Resend with an idempotency key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "em_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await sendLicenseEmail(email, env)).toEqual({ ok: true, id: "em_1" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers["Idempotency-Key"]).toBe("license-lic-1");
    expect(JSON.parse(init.body)).toMatchObject({ from: env.EMAIL_FROM, to: ["budi@x.id"] });
  });

  it("reports Resend errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: "domain not verified" }), { status: 403 })));
    expect(await sendLicenseEmail(email, env)).toEqual({ ok: false, error: "Resend 403: domain not verified" });
  });
});
