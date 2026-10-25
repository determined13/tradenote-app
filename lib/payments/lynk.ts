// Lynk.id webhooks: https://documenter.getpostman.com/view/3211564/2sB2cVf2Kp
// Pure functions: signature check and reading the fields we need.

import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const item = z
  .object({
    title: z.string().nullish(),
    uuid: z.string().nullish(),
    qty: z.number().nullish(),
  })
  .passthrough();

export const lynkEventSchema = z.object({
  event: z.string().min(1),
  data: z
    .object({
      message_action: z.string().nullish(),
      message_id: z.string().min(1),
      message_data: z
        .object({
          refId: z.string().min(1),
          createdAt: z.string().nullish(),
          customer: z.object({ email: z.string().nullish(), name: z.string().nullish() }).passthrough().nullish(),
          items: z.array(item).nullish(),
          totals: z.object({ grandTotal: z.union([z.number(), z.string()]) }).passthrough(),
        })
        .passthrough(),
    })
    .passthrough(),
});

export type LynkEvent = z.infer<typeof lynkEventSchema>;

/**
 * Lynk.id sends X-Lynk-Signature = SHA-256 hex of
 * grandTotal + refId + message_id + merchant key.
 * The merchant key appears in the Lynk.id dashboard after saving a webhook URL.
 */
export function lynkSignature(event: LynkEvent, merchantKey: string): string {
  const { message_id, message_data } = event.data;
  const text = `${message_data.totals.grandTotal}${message_data.refId}${message_id}${merchantKey}`;
  return createHash("sha256").update(text).digest("hex");
}

export function verifyLynkSignature(event: LynkEvent, signature: string | null, merchantKey: string): boolean {
  if (!signature || !merchantKey) return false;
  const expected = Buffer.from(lynkSignature(event, merchantKey));
  const received = Buffer.from(signature.trim().toLowerCase());
  return received.length === expected.length && timingSafeEqual(received, expected);
}

const emailSchema = z.string().trim().toLowerCase().pipe(z.email());

export function lynkBuyerEmail(event: LynkEvent): string | null {
  const parsed = emailSchema.safeParse(event.data.message_data.customer?.email);
  return parsed.success ? parsed.data : null;
}

export function lynkProductNames(event: LynkEvent): string | null {
  const names = (event.data.message_data.items ?? []).map((i) => i.title).filter(Boolean);
  return names.length ? names.join(", ") : null;
}

/**
 * Products that grant access, from LYNK_PRODUCTS (comma separated). An item
 * matches when its uuid or its title (ignoring case) equals an entry.
 */
export function allowedLynkProducts(value = process.env.LYNK_PRODUCTS): string[] {
  return (value ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
}

export function hasAllowedProduct(event: LynkEvent, allowed: string[]): boolean {
  return (event.data.message_data.items ?? []).some(
    (i) => allowed.includes((i.uuid ?? "").toLowerCase()) || allowed.includes((i.title ?? "").trim().toLowerCase()),
  );
}
