import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { RetryLaterError } from "./licenses";
import { buyerEmail, scalevEventSchema, verifyScalevSignature, type ScalevEvent } from "./scalev";
import { handleScalevEvent, type ScalevDeps } from "./scalev-handler";

const SECRET = "whsec_test";
const sign = (body: string, secret = SECRET) => createHmac("sha256", secret).update(body).digest("base64");

// Shapes follow https://dev.scalev.com/docs/payload-example
const orderCreated = scalevEventSchema.parse({
  event: "order.created",
  unique_id: "event_created_1",
  timestamp: "2026-10-25T01:00:00Z",
  data: {
    id: "01948092-9b80-7f91-b23d-1a8686278331",
    order_id: "251025ABCDEF",
    customer: { name: "Budi", email: "Budi@Example.com" },
    destination_address: { email: "budi@example.com" },
    orderlines: [{ product_name: "TradeNote Pro", variant_unique_id: "variant_TRADENOTE" }],
  },
});

const paymentReceived = (overrides: Record<string, unknown> = {}): ScalevEvent =>
  scalevEventSchema.parse({
    event: "payment.received",
    unique_id: "event_paid_1",
    data: {
      id: orderCreated.data.id,
      order_id: "251025ABCDEF",
      payment_status: "paid",
      customer: { email: "budi@example.com" },
      // Staff email in the history must never receive the license.
      payment_status_history: [
        { status: "unpaid", by: { email: "staff@toko.com" } },
        { status: "paid", by: { email: "staff@toko.com" } },
      ],
      ...overrides,
    },
  });

function deps(overrides: Partial<ScalevDeps> = {}): ScalevDeps & { grant: ReturnType<typeof vi.fn> } {
  return {
    findOrderSnapshot: vi.fn().mockResolvedValue(orderCreated.data),
    grant: vi.fn().mockResolvedValue("license_created_email_sent"),
    allowedVariants: ["variant_TRADENOTE"],
    ...overrides,
  } as ScalevDeps & { grant: ReturnType<typeof vi.fn> };
}

describe("verifyScalevSignature", () => {
  const body = JSON.stringify(orderCreated);
  it("accepts the exact body signed with the secret", () => {
    expect(verifyScalevSignature(Buffer.from(body), sign(body), SECRET)).toBe(true);
  });
  it("rejects a changed body, a wrong secret, or no signature", () => {
    expect(verifyScalevSignature(Buffer.from(body + " "), sign(body), SECRET)).toBe(false);
    expect(verifyScalevSignature(Buffer.from(body), sign(body, "other"), SECRET)).toBe(false);
    expect(verifyScalevSignature(Buffer.from(body), null, SECRET)).toBe(false);
    expect(verifyScalevSignature(Buffer.from(body), sign(body), "")).toBe(false);
  });
});

describe("buyerEmail", () => {
  it("prefers the customer email and normalizes it", () => {
    expect(buyerEmail(orderCreated.data)).toBe("budi@example.com");
  });
  it("falls back to the shipping address email", () => {
    expect(buyerEmail({ ...orderCreated.data, customer: { email: "not-an-email" } })).toBe("budi@example.com");
  });
});

describe("handleScalevEvent", () => {
  it("grants a license for a paid order of the TradeNote variant", async () => {
    const d = deps();
    expect(await handleScalevEvent(paymentReceived(), d)).toBe("license_created_email_sent");
    expect(d.grant).toHaveBeenCalledWith({
      source: "scalev",
      orderId: orderCreated.data.id,
      email: "budi@example.com",
      product: "TradeNote Pro",
      payload: { order_number: "251025ABCDEF", event: "payment.received", unique_id: "event_paid_1" },
    });
  });

  it("also grants for settled, and leaves duplicates to grantLicense", async () => {
    const d = deps();
    await handleScalevEvent(paymentReceived({ payment_status: "settled" }), d);
    expect(d.grant).toHaveBeenCalledTimes(1);
  });

  it("ignores payments that are not paid or settled", async () => {
    const d = deps();
    expect(await handleScalevEvent(paymentReceived({ payment_status: "unpaid" }), d)).toBe("ignored_status_unpaid");
    expect(d.grant).not.toHaveBeenCalled();
  });

  it("ignores orders for other products", async () => {
    const d = deps({ allowedVariants: ["variant_SOMETHING_ELSE"] });
    expect(await handleScalevEvent(paymentReceived(), d)).toBe("ignored_other_product");
    expect(d.grant).not.toHaveBeenCalled();
  });

  it("asks Scalev to retry when payment arrives before order.created", async () => {
    const d = deps({ findOrderSnapshot: vi.fn().mockResolvedValue(null) });
    await expect(handleScalevEvent(paymentReceived(), d)).rejects.toBeInstanceOf(RetryLaterError);
  });

  it("without a variant filter, grants even before order.created", async () => {
    const d = deps({ findOrderSnapshot: vi.fn().mockResolvedValue(null), allowedVariants: [] });
    expect(await handleScalevEvent(paymentReceived(), d)).toBe("license_created_email_sent");
    expect(d.grant.mock.calls[0][0]).toMatchObject({ email: "budi@example.com", product: null });
  });

  it("uses the snapshot email when the payment has none, and never a staff email", async () => {
    const d = deps();
    await handleScalevEvent(paymentReceived({ customer: null }), d);
    expect(d.grant.mock.calls[0][0].email).toBe("budi@example.com");

    const noEmail = deps({ findOrderSnapshot: vi.fn().mockResolvedValue({ ...orderCreated.data, customer: null, destination_address: null }) });
    expect(await handleScalevEvent(paymentReceived({ customer: null }), noEmail)).toBe("manual_review_no_email");
    expect(noEmail.grant).not.toHaveBeenCalled();
  });

  it("records payment.failed without revoking, so a later payment keeps access (audit #4)", async () => {
    const d = deps();
    const failed = { ...paymentReceived({ payment_status: "conflict" }), event: "payment.failed" };
    expect(await handleScalevEvent(failed, d)).toBe("payment_conflict_recorded");
    // received → failed → received: the buyer still gets (and keeps) the license.
    await handleScalevEvent(paymentReceived(), d);
    await handleScalevEvent(failed, d);
    await handleScalevEvent(paymentReceived({ payment_status: "settled" }), d);
    expect(d.grant).toHaveBeenCalledTimes(2);
    expect(await handleScalevEvent(orderCreated, d)).toBe("order_snapshot_saved");
  });
});
