import type { Json } from "@/lib/types/database";
import { grantLicense, RetryLaterError } from "@/lib/payments/licenses";
import { allowedLynkProducts, lynkEventSchema, verifyLynkSignature } from "@/lib/payments/lynk";
import { handleLynkEvent, LYNK_SOURCE } from "@/lib/payments/lynk-handler";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Lynk.id webhook. In Lynk.id → Settings → Integrations → Webhook, save
 *   https://<your-domain>/api/webhooks/lynk
 * then copy the Merchant Key shown there into LYNK_MERCHANT_KEY.
 *
 * 200 tells Lynk.id the event is handled; any other status makes it retry.
 */
export async function POST(request: Request) {
  let event;
  try {
    event = lynkEventSchema.parse(await request.json());
  } catch {
    return Response.json({ ok: false, error: "invalid payload" }, { status: 400 });
  }

  const merchantKey = process.env.LYNK_MERCHANT_KEY ?? "";
  if (!verifyLynkSignature(event, request.headers.get("x-lynk-signature"), merchantKey)) {
    return Response.json({ ok: false, error: "invalid signature" }, { status: 401 });
  }

  const admin = createSupabaseAdminClient();
  const eventId = event.data.message_id;
  const orderId = event.data.message_data.refId;

  const { error: inboxError } = await admin.from("payment_events").upsert(
    { source: LYNK_SOURCE, event_id: eventId, event_name: event.event, order_id: orderId, payload: event as unknown as Json },
    { onConflict: "source,event_id", ignoreDuplicates: true },
  );
  if (inboxError) {
    console.error("Lynk.id webhook: could not store event", inboxError);
    return Response.json({ ok: false }, { status: 503 });
  }

  // Platforms resend events: one that already finished is not processed again.
  const { data: previous } = await admin
    .from("payment_events")
    .select("processed_at, result")
    .eq("source", LYNK_SOURCE)
    .eq("event_id", eventId)
    .maybeSingle();
  if (previous?.processed_at) return Response.json({ ok: true, result: previous.result, replay: true });

  let result: string;
  try {
    result = await handleLynkEvent(event, {
      grant: (input) => grantLicense(admin, input),
      allowedProducts: allowedLynkProducts(),
    });
  } catch (error) {
    console.error(`Lynk.id webhook ${eventId}: will retry`, error);
    return Response.json({ ok: false }, { status: error instanceof RetryLaterError ? 503 : 500 });
  }

  await admin
    .from("payment_events")
    .update({ processed_at: new Date().toISOString(), result })
    .eq("source", LYNK_SOURCE)
    .eq("event_id", eventId);

  return Response.json({ ok: true, result });
}
