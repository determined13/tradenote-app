import "server-only";

import type { GrantInput } from "./licenses";
import { hasAllowedProduct, lynkBuyerEmail, lynkProductNames, type LynkEvent } from "./lynk";

export const LYNK_SOURCE = "lynk";

export type LynkDeps = {
  grant: (input: GrantInput) => Promise<string>;
  allowedProducts: string[];
};

/** Handles one verified Lynk.id event. Returns what was done. */
export async function handleLynkEvent(event: LynkEvent, deps: LynkDeps): Promise<string> {
  if (event.event !== "payment.received") return `ignored_event_${event.event}`;

  const { message_action, message_data } = event.data;
  if (message_action && message_action.toUpperCase() !== "SUCCESS") return `ignored_action_${message_action}`;

  // Required, so the dashboard's "Test URL" sample (and other products) never create a license.
  if (!deps.allowedProducts.length) {
    console.warn("Lynk.id payment ignored: set LYNK_PRODUCTS to the product title or item uuid of TradeNote");
    return "ignored_no_product_filter";
  }
  if (!hasAllowedProduct(event, deps.allowedProducts)) return "ignored_other_product";

  const email = lynkBuyerEmail(event);
  if (!email) {
    console.error(`Lynk.id payment ${message_data.refId} has no buyer email. Add the license manually.`);
    return "manual_review_no_email";
  }

  return deps.grant({
    source: LYNK_SOURCE,
    orderId: message_data.refId,
    email,
    product: lynkProductNames(event),
    payload: { ref_id: message_data.refId, message_id: event.data.message_id, created_at: message_data.createdAt ?? null },
  });
}
