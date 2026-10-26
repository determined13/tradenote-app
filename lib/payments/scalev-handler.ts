import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { grantLicense, RetryLaterError, type GrantInput } from "./licenses";
import {
  allowedVariants,
  buyerEmail,
  isPaidStatus,
  productNames,
  scalevEventSchema,
  type ScalevEvent,
  type ScalevOrder,
  variantIds,
} from "./scalev";

export const SCALEV_SOURCE = "scalev";

/** Database work the handler needs, so the rules can be tested without a database. */
export type ScalevDeps = {
  findOrderSnapshot: (orderId: string) => Promise<ScalevOrder | null>;
  grant: (input: GrantInput) => Promise<string>;
  allowedVariants: string[];
};

export function scalevDeps(admin: SupabaseClient<Database>): ScalevDeps {
  return {
    async findOrderSnapshot(orderId) {
      const { data, error } = await admin
        .from("payment_events")
        .select("payload")
        .eq("source", SCALEV_SOURCE)
        .eq("order_id", orderId)
        .eq("event_name", "order.created")
        .limit(1)
        .maybeSingle();
      if (error) throw new RetryLaterError(`snapshot lookup failed: ${error.message}`);
      const parsed = scalevEventSchema.safeParse(data?.payload);
      return parsed.success ? parsed.data.data : null;
    },
    grant: (input) => grantLicense(admin, input),
    allowedVariants: allowedVariants(),
  };
}

/**
 * Handles one verified Scalev event. Returns what was done; throws
 * RetryLaterError when Scalev should send the event again later.
 */
export async function handleScalevEvent(event: ScalevEvent, deps: ScalevDeps): Promise<string> {
  const order = event.data;

  switch (event.event) {
    case "order.created":
      return "order_snapshot_saved";

    case "payment.received": {
      if (!isPaidStatus(order.payment_status)) return `ignored_status_${order.payment_status ?? "missing"}`;

      const snapshot = await deps.findOrderSnapshot(order.id);
      if (deps.allowedVariants.length) {
        // Payment can arrive before order.created; wait for it instead of guessing the product.
        if (!snapshot) throw new RetryLaterError("order.created not received yet");
        if (!variantIds(snapshot).some((id) => deps.allowedVariants.includes(id))) return "ignored_other_product";
      }

      const email = buyerEmail(order) ?? buyerEmail(snapshot);
      if (!email) {
        console.error(`Scalev order ${order.order_id ?? order.id} is paid but has no buyer email. Add the license manually.`);
        return "manual_review_no_email";
      }

      return deps.grant({
        source: SCALEV_SOURCE,
        orderId: order.id,
        email,
        product: productNames(snapshot),
        payload: { order_number: order.order_id ?? null, event: event.event, unique_id: event.unique_id },
      });
    }

    case "payment.failed":
      // "conflict" is not a refund, and a later paid event must not be undone by
      // it. Recorded in payment_events for the admin; revoke manually if needed.
      console.warn(`Scalev order ${order.order_id ?? order.id}: payment conflict, license unchanged`);
      return "payment_conflict_recorded";

    default:
      return `ignored_event_${event.event}`;
  }
}
