import type { Json } from "@/lib/types/database";
import { RetryLaterError } from "@/lib/payments/licenses";
import { scalevEventSchema, verifyScalevSignature } from "@/lib/payments/scalev";
import { handleScalevEvent, SCALEV_SOURCE, scalevDeps } from "@/lib/payments/scalev-handler";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Scalev webhook. In Scalev → Settings → Developers → Webhooks, register
 *   https://<your-domain>/api/webhooks/scalev
 * with the events order.created, payment.received and payment.failed, and put
 * the Signing Secret in SCALEV_WEBHOOK_SIGNING_SECRET.
 *
 * Any 2xx tells Scalev the event is handled; 5xx makes Scalev retry it.
 */
export async function POST(request: Request) {
  const secret = process.env.SCALEV_WEBHOOK_SIGNING_SECRET ?? "";
  const rawBody = Buffer.from(await request.arrayBuffer());
  if (!verifyScalevSignature(rawBody, request.headers.get("x-scalev-hmac-sha256"), secret)) {
    return Response.json({ ok: false, error: "invalid signature" }, { status: 401 });
  }

  let event;
  try {
    event = scalevEventSchema.parse(JSON.parse(rawBody.toString("utf8")));
  } catch {
    return Response.json({ ok: false, error: "invalid payload" }, { status: 400 });
  }

  const admin = createSupabaseAdminClient();

  // Save the event first, once per unique_id, so nothing is lost if processing fails.
  const { error: inboxError } = await admin.from("payment_events").upsert(
    {
      source: SCALEV_SOURCE,
      event_id: event.unique_id,
      event_name: event.event,
      order_id: event.data.id,
      payload: event as unknown as Json,
    },
    { onConflict: "source,event_id", ignoreDuplicates: true },
  );
  if (inboxError) {
    console.error("Scalev webhook: could not store event", inboxError);
    return Response.json({ ok: false }, { status: 503 });
  }

  // Platforms resend events: one that already finished is not processed again.
  const { data: previous } = await admin
    .from("payment_events")
    .select("processed_at, result")
    .eq("source", SCALEV_SOURCE)
    .eq("event_id", event.unique_id)
    .maybeSingle();
  if (previous?.processed_at) return Response.json({ ok: true, result: previous.result, replay: true });

  let result: string;
  try {
    result = await handleScalevEvent(event, scalevDeps(admin));
  } catch (error) {
    console.error(`Scalev webhook ${event.event} ${event.unique_id}: will retry`, error);
    const status = error instanceof RetryLaterError ? 503 : 500;
    return Response.json({ ok: false }, { status });
  }

  await admin
    .from("payment_events")
    .update({ processed_at: new Date().toISOString(), result })
    .eq("source", SCALEV_SOURCE)
    .eq("event_id", event.unique_id);

  return Response.json({ ok: true, result });
}
