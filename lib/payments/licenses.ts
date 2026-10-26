import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { sendLicenseEmail } from "@/lib/email/license-email";
import { generateLicenseKey, normalizeEmail } from "@/lib/license-key";
import type { Database, Json } from "@/lib/types/database";

type Admin = SupabaseClient<Database>;

/** Thrown when the work should be retried later (the webhook answers 5xx). */
export class RetryLaterError extends Error {}

export type GrantInput = {
  source: string;
  orderId: string;
  email: string;
  product: string | null;
  payload: unknown;
};

/**
 * Creates the license for a paid order (once) and emails the key (once).
 * Safe to call again for the same order: platforms resend webhooks.
 * Returns a short description of what happened.
 */
export async function grantLicense(admin: Admin, input: GrantInput): Promise<string> {
  const email = normalizeEmail(input.email);

  const { error: insertError } = await admin.from("licenses").upsert(
    {
      email,
      license_key: generateLicenseKey(),
      source: input.source,
      order_id: input.orderId,
      product: input.product,
      raw_payload: input.payload as Json,
    },
    { onConflict: "source,order_id", ignoreDuplicates: true },
  );
  if (insertError) throw new RetryLaterError(`license insert failed: ${insertError.message}`);

  const { data: license, error } = await admin
    .from("licenses")
    .select("id, email, license_key, product, status, key_emailed_at")
    .eq("source", input.source)
    .eq("order_id", input.orderId)
    .single();
  if (error) throw new RetryLaterError(`license lookup failed: ${error.message}`);

  if (license.status !== "active") return "license_revoked_not_sent";
  if (license.key_emailed_at) return "license_exists_email_already_sent";

  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM || !process.env.APP_URL) {
    // Answer with an error so the platform retries; the license is saved and the
    // key can also be sent later with: npm run license -- send-pending
    throw new RetryLaterError("license saved, but email is not configured (RESEND_API_KEY, EMAIL_FROM, APP_URL)");
  }

  const sent = await sendLicenseEmail({
    to: license.email,
    licenseKey: license.license_key,
    product: license.product,
    licenseId: license.id,
  });
  if (!sent.ok) throw new RetryLaterError(`license email failed: ${sent.error}`);

  await admin.from("licenses").update({ key_emailed_at: new Date().toISOString() }).eq("id", license.id);
  return "license_created_email_sent";
}

/** Revokes the license of an order (refund, failed or reversed payment). */
export async function revokeLicense(admin: Admin, source: string, orderId: string): Promise<string> {
  const { data, error } = await admin
    .from("licenses")
    .update({ status: "revoked" })
    .eq("source", source)
    .eq("order_id", orderId)
    .select("id");
  if (error) throw new RetryLaterError(`license revoke failed: ${error.message}`);
  return data.length ? "license_revoked" : "no_license_for_order";
}
