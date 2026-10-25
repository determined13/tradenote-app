// Sends the license key to a buyer through Resend (https://resend.com).
// Shared by the app and scripts/license.mjs, so keep this file free of
// Next.js or "@/" imports.

export type LicenseEmail = {
  to: string;
  licenseKey: string;
  product: string | null;
  /** Used so a retried send does not deliver the same email twice. */
  licenseId: string;
};

export type SendResult = { ok: true; id: string } | { ok: false; error: string };

/** Reads RESEND_API_KEY, EMAIL_FROM, APP_URL and optional EMAIL_REPLY_TO. */
type EmailEnv = Record<string, string | undefined>;

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function buildLicenseEmail({ licenseKey, product, to }: LicenseEmail, appUrl: string) {
  const loginUrl = `${appUrl.replace(/\/$/, "")}/masuk`;
  const productName = product?.trim() || "TradeNote";
  const subject = "License key TradeNote kamu";

  const text = [
    `Terima kasih sudah membeli ${productName}.`,
    "",
    `License key kamu: ${licenseKey}`,
    "",
    "Cara masuk:",
    `1. Buka ${loginUrl}`,
    `2. Isi email ${to}`,
    "3. Isi license key di atas, lalu klik Masuk.",
    "",
    "Simpan email ini. License key hanya bisa dipakai dengan email ini.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="id"><body style="margin:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#1a1d21">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px;padding:32px">
      <tr><td>
        <p style="margin:0 0 4px;font-size:12px;letter-spacing:3px;color:#159a62;font-weight:bold">TRADENOTE</p>
        <h1 style="margin:0 0 16px;font-size:20px">Terima kasih sudah membeli ${escapeHtml(productName)}</h1>
        <p style="margin:0 0 8px;font-size:14px;color:#4a525c">License key kamu:</p>
        <p style="margin:0 0 24px;padding:14px 16px;background:#f0faf5;border:1px solid #bfe8d4;border-radius:8px;font-family:'Courier New',monospace;font-size:18px;font-weight:bold;letter-spacing:1px;text-align:center">${escapeHtml(licenseKey)}</p>
        <p style="margin:0 0 8px;font-size:14px">Cara masuk:</p>
        <ol style="margin:0 0 24px;padding-left:20px;font-size:14px;line-height:1.6;color:#4a525c">
          <li>Buka halaman masuk TradeNote</li>
          <li>Isi email <strong>${escapeHtml(to)}</strong></li>
          <li>Isi license key di atas, lalu klik Masuk</li>
        </ol>
        <p style="margin:0 0 24px;text-align:center">
          <a href="${escapeHtml(loginUrl)}" style="display:inline-block;background:#2fd18b;color:#062615;text-decoration:none;font-weight:bold;padding:12px 24px;border-radius:8px">Masuk ke TradeNote</a>
        </p>
        <p style="margin:0;font-size:12px;color:#8a96a3">Simpan email ini. License key hanya bisa dipakai bersama email ini.</p>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;

  return { subject, text, html };
}

export async function sendLicenseEmail(email: LicenseEmail, env: EmailEnv = process.env): Promise<SendResult> {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM || !env.APP_URL) {
    return { ok: false, error: "RESEND_API_KEY, EMAIL_FROM and APP_URL must be set" };
  }
  const { subject, text, html } = buildLicenseEmail(email, env.APP_URL);

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `license-${email.licenseId}`,
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM,
        to: [email.to],
        subject,
        text,
        html,
        ...(env.EMAIL_REPLY_TO && { reply_to: env.EMAIL_REPLY_TO }),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!response.ok || !body.id) return { ok: false, error: `Resend ${response.status}: ${body.message ?? "unknown error"}` };
    return { ok: true, id: body.id };
  } catch (error) {
    return { ok: false, error: `Resend request failed: ${(error as Error).message}` };
  }
}
