// Scalev webhooks: https://dev.scalev.com/docs/webhook-events
// Pure functions: signature check and reading the fields we need.

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * Scalev signs the raw body with HMAC-SHA256 and sends it Base64-encoded in
 * the X-Scalev-Hmac-Sha256 header. Check the exact bytes, before parsing.
 */
export function verifyScalevSignature(rawBody: Buffer, signature: string | null, secret: string): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const received = Buffer.from(signature.trim(), "base64");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

const emailSchema = z.string().trim().toLowerCase().pipe(z.email());

const orderData = z
  .object({
    id: z.string().min(1),
    order_id: z.string().nullish(),
    payment_status: z.string().nullish(),
    customer: z.object({ email: z.string().nullish() }).passthrough().nullish(),
    destination_address: z.object({ email: z.string().nullish() }).passthrough().nullish(),
    orderlines: z
      .array(
        z
          .object({ product_name: z.string().nullish(), variant_unique_id: z.string().nullish() })
          .passthrough(),
      )
      .nullish(),
  })
  .passthrough();

export const scalevEventSchema = z.object({
  event: z.string().min(1),
  unique_id: z.string().min(1),
  timestamp: z.string().nullish(),
  data: orderData,
});

export type ScalevEvent = z.infer<typeof scalevEventSchema>;
export type ScalevOrder = ScalevEvent["data"];

/** The buyer's email. Never the staff emails in payment_status_history. */
export function buyerEmail(order: ScalevOrder | null | undefined): string | null {
  for (const candidate of [order?.customer?.email, order?.destination_address?.email]) {
    const parsed = emailSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return null;
}

export function variantIds(order: ScalevOrder | null | undefined): string[] {
  return (order?.orderlines ?? []).map((line) => line.variant_unique_id).filter((id): id is string => Boolean(id));
}

export function productNames(order: ScalevOrder | null | undefined): string | null {
  const names = (order?.orderlines ?? []).map((line) => line.product_name).filter(Boolean);
  return names.length ? names.join(", ") : null;
}

export const isPaidStatus = (status: string | null | undefined) => status === "paid" || status === "settled";

/** Variant IDs that grant TradeNote access, from SCALEV_VARIANT_IDS (comma separated). */
export function allowedVariants(value = process.env.SCALEV_VARIANT_IDS): string[] {
  return (value ?? "").split(",").map((v) => v.trim()).filter(Boolean);
}
