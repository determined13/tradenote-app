import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { allowedLynkProducts, lynkEventSchema, verifyLynkSignature, type LynkEvent } from "./lynk";
import { handleLynkEvent } from "./lynk-handler";

const KEY = "merchant_test_key";

// Sample from https://documenter.getpostman.com/view/3211564/2sB2cVf2Kp
const sample = {
  event: "payment.received",
  data: {
    message_action: "SUCCESS",
    message_code: "0",
    message_data: {
      createdAt: "2025-04-10T14:30:45",
      customer: { email: "User@Lynk.id", name: "Lynk User", phone: "0812345677889" },
      items: [{ price: 25000, qty: 1, title: "Digital Produk", uuid: "63cfd869524d15196a557388-8244-36439" }],
      refId: "13f8d23beeb2aacbbc01c94060cc88d7",
      totals: { grandTotal: 72000, totalPrice: 25000 },
    },
    message_id: "API_CALL_1744270275143115_4624014",
  },
};

const parse = (body: unknown): LynkEvent => lynkEventSchema.parse(body);
const docSignature = (key = KEY) =>
  createHash("sha256").update(`72000${sample.data.message_data.refId}${sample.data.message_id}${key}`).digest("hex");

describe("verifyLynkSignature", () => {
  it("matches the documented formula: grandTotal + refId + message_id + merchant key", () => {
    expect(verifyLynkSignature(parse(sample), docSignature(), KEY)).toBe(true);
    expect(verifyLynkSignature(parse(sample), docSignature().toUpperCase(), KEY)).toBe(true);
  });

  it("rejects a wrong key, a changed amount, or no signature", () => {
    expect(verifyLynkSignature(parse(sample), docSignature("other"), KEY)).toBe(false);
    const changed = structuredClone(sample);
    changed.data.message_data.totals.grandTotal = 1;
    expect(verifyLynkSignature(parse(changed), docSignature(), KEY)).toBe(false);
    expect(verifyLynkSignature(parse(sample), null, KEY)).toBe(false);
    expect(verifyLynkSignature(parse(sample), docSignature(), "")).toBe(false);
  });
});

describe("handleLynkEvent", () => {
  const deps = (allowed = ["digital produk"]) => ({
    grant: vi.fn().mockResolvedValue("license_created_email_sent"),
    allowedProducts: allowed,
  });

  it("grants a license for a paid TradeNote product", async () => {
    const d = deps();
    expect(await handleLynkEvent(parse(sample), d)).toBe("license_created_email_sent");
    expect(d.grant).toHaveBeenCalledWith({
      source: "lynk",
      orderId: "13f8d23beeb2aacbbc01c94060cc88d7",
      email: "user@lynk.id",
      product: "Digital Produk",
      payload: { ref_id: "13f8d23beeb2aacbbc01c94060cc88d7", message_id: "API_CALL_1744270275143115_4624014", created_at: "2025-04-10T14:30:45" },
    });
  });

  it("matches products by item uuid too", async () => {
    const d = deps(allowedLynkProducts("63CFD869524D15196A557388-8244-36439"));
    expect(await handleLynkEvent(parse(sample), d)).toBe("license_created_email_sent");
  });

  it("never grants without a product filter (protects against the Test URL sample)", async () => {
    const d = deps([]);
    await expect(handleLynkEvent(parse(sample), d)).rejects.toThrow("LYNK_PRODUCTS");
    expect(d.grant).not.toHaveBeenCalled();
  });

  it("can retry a paid event after the product filter is configured", async () => {
    const d = deps([]);
    await expect(handleLynkEvent(parse(sample), d)).rejects.toThrow("LYNK_PRODUCTS");
    d.allowedProducts = ["digital produk"];
    expect(await handleLynkEvent(parse(sample), d)).toBe("license_created_email_sent");
    expect(d.grant).toHaveBeenCalledTimes(1);
  });

  it("ignores other products, unsuccessful messages and other events", async () => {
    expect(await handleLynkEvent(parse(sample), deps(["ebook lain"]))).toBe("ignored_other_product");
    const failed = structuredClone(sample);
    failed.data.message_action = "FAILED";
    expect(await handleLynkEvent(parse(failed), deps())).toBe("ignored_action_FAILED");
    expect(await handleLynkEvent(parse({ ...sample, event: "payment.pending" }), deps())).toBe("ignored_event_payment.pending");
  });

  it("sends paid orders without an email to manual review", async () => {
    const noEmail = structuredClone(sample);
    noEmail.data.message_data.customer.email = "";
    const d = deps();
    expect(await handleLynkEvent(parse(noEmail), d)).toBe("manual_review_no_email");
    expect(d.grant).not.toHaveBeenCalled();
  });
});
