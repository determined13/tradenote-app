import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Trade } from "@/lib/types/trade";
import { extractedTradeSchema, toTradeRows, withImportOccurrences, type ClosedDeal, type ExtractedTrade } from "./mt5";
import { parseStatement } from "./statement";
import { ImportConflictError, planTradeImport, type ImportPlan } from "./reconcile";

const a: ClosedDeal = { ticket: "1002", volume: 0.1, open_price: 2650, close_price: 2651,
  open_time: "2026.10.22 09:00:00", close_time: "2026.10.22 09:10:00", profit: 10, swap: 0, commission: 0 };
const b: ClosedDeal = { ...a, ticket: "1003", close_price: 2653, close_time: "2026.10.22 09:20:00", profit: 30 };
function position(deals: ClosedDeal[]): ExtractedTrade {
  const volume = deals.reduce((s, c) => s + c.volume, 0);
  return extractedTradeSchema.parse({ symbol: "XAUUSD", side: "buy", ticket: "2001", volume,
    open_price: 2650, close_price: deals.reduce((s, c) => s + c.volume * c.close_price, 0) / volume,
    open_time: a.open_time, close_time: deals.at(-1)!.close_time,
    profit: deals.reduce((s, c) => s + c.profit, 0), swap: 0,
    commission: deals.reduce((s, c) => s + c.commission, 0), stop_loss: null, closed_deals: deals });
}
let sequence = 0;
function apply(plan: ImportPlan, previous: Trade[]): Trade[] {
  const removed = new Set([...plan.removals.map((r) => r.id), ...plan.changes.flatMap((r) => r.id ? [r.id] : [])]);
  return [...previous.filter((r) => !removed.has(r.id)), ...plan.changes.map((c) => ({
    ...previous.find((r) => r.id === c.id), ...c.row,
    id: c.id ?? `id-${++sequence}`, updated_at: `revision-${++sequence}`, account_id: "account", user_id: "user",
  } as unknown as Trade))];
}
const plan = (ts: ExtractedTrade[], saved: Trade[] = []) => planTradeImport(ts, "broker_report",
  toTradeRows(ts, "broker_report").rows.map((r) => r.import_fingerprint!), saved);

describe("transactional import reconciliation plans", () => {
  it("unions disjoint partial closes, then tolerates full and smaller reimports", () => {
    let saved = apply(plan([position([a])]), []);
    saved = apply(plan([position([b])], saved), saved);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ quantity: 0.2, pnl: 40, exit_price: 2652 });
    expect(plan([position([a, b])], saved)).toMatchObject({ inserted: 0, updated: 0, duplicates: 1 });
    expect(plan([position([a])], saved)).toMatchObject({ inserted: 0, updated: 0, duplicates: 1 });
  });

  it("replaces an old aggregate partial only when the fuller deal evidence arrives", () => {
    const old = { ...toTradeRows([position([a])], "broker_report").rows[0], id: "old", updated_at: "revision-old" } as unknown as Trade;
    const result = plan([position([a, b])], [old]);
    expect(result).toMatchObject({ inserted: 0, updated: 1 });
    expect(result.changes[0].row).toMatchObject({ pnl: 40, quantity: 0.2 });
  });

  it("keeps a complete Positions snapshot until all its Deals are known", () => {
    const snapshot = { ...position([a, b]), closed_deals: undefined };
    let saved = apply(plan([snapshot]), []);
    saved = apply(plan([position([a])], saved), saved);
    expect(saved[0].pnl).toBe(40);
    saved = apply(plan([position([a, b])], saved), saved);
    expect(saved).toHaveLength(1);
    expect(saved[0].pnl).toBe(40);
    expect(plan([snapshot], saved).changes[0]?.row.pnl ?? saved[0].pnl).toBe(40);
  });

  it("consolidates old closing-deal identities without inserting a duplicate position", () => {
    const old = [a, b].map((c, i) => ({ ...toTradeRows([{ ...position([c]), ticket: c.ticket }], "broker_report").rows[0],
      id: `legacy-${i}`, updated_at: "old", import_metadata: null } as unknown as Trade));
    const result = plan([position([a, b])], old);
    expect(result).toMatchObject({ inserted: 0, updated: 1 });
    expect(result.removals).toHaveLength(1);
    expect(result.changes[0].row.pnl).toBe(40);
    expect(apply(result, old)).toHaveLength(1);
  });

  it("recognises all 31 old HF closing-deal fingerprints on upgrade", () => {
    const fixture = readFileSync(new URL("./__fixtures__/hf-markets-daily.txt", import.meta.url), "utf8");
    const parsed = parseStatement(fixture)!;
    const trades = parsed.trades.map((t) => extractedTradeSchema.parse(t));
    const old = trades.map((t, i) => ({ ...toTradeRows([{ ...t, ticket: t.closed_deals![0].ticket }], "broker_report").rows[0],
      id: `old-${i}`, updated_at: "old", import_metadata: null } as unknown as Trade));
    expect(old).toHaveLength(31);
    const result = plan(trades, old);
    expect(result.inserted).toBe(0);
    expect(result.updated).toBe(31);
  });

  it("upgrades an exact old minute fingerprint without confusing a different second", () => {
    const t = { ...position([a]), ticket: null, closed_deals: undefined };
    const row = toTradeRows([t], "screenshot").rows[0];
    const legacy = { ...row, import_fingerprint: row.import_fingerprint!.replace("09:10:00", "09:10"), id: "old", updated_at: "old" } as unknown as Trade;
    const result = planTradeImport([t], "screenshot", [row.import_fingerprint!], [legacy]);
    expect(result).toMatchObject({ inserted: 0, updated: 1 });
  });

  it("refuses conflicting deal values and ambiguous snapshots before any write", () => {
    const saved = apply(plan([position([a])]), []);
    expect(() => plan([position([{ ...a, profit: 50 }])], saved)).toThrow(ImportConflictError);
    const snapshot = { ...position([a]), closed_deals: undefined };
    const savedSnapshot = apply(plan([snapshot]), []);
    expect(() => plan([{ ...snapshot, profit: 11 }], savedSnapshot)).toThrow(ImportConflictError);
    expect(savedSnapshot[0].pnl).toBe(10);
  });

  it("blocks unresolved legacy tickets rather than adding historical duplicates", () => {
    const snapshot = { ...position([a, b]), closed_deals: undefined };
    const legacy = { ...toTradeRows([snapshot], "broker_report").rows[0],
      ticket: "9999", import_fingerprint: "T:9999", id: "unresolved", updated_at: "old" } as unknown as Trade;
    expect(() => plan([snapshot], [legacy])).toThrow("nomor deal penghubungnya");
  });

  it("keeps globally assigned identities when a batch begins at occurrence 1000", () => {
    const t = { ...position([a]), ticket: null, closed_deals: undefined, image: 1 };
    const all = withImportOccurrences(Array.from({ length: 1001 }, () => ({ ...t })));
    const chunk = all.slice(1000), key = toTradeRows(chunk, "screenshot").rows[0].import_fingerprint!;
    expect(key.endsWith("#1000")).toBe(true);
    const result = planTradeImport(chunk, "screenshot", [key], []);
    expect(result.changes[0].row.import_fingerprint).toBe(key);
  });

  it("rounds allocated costs only after summing partial closes", () => {
    const aa = { ...a, commission: -0.003 }, bb = { ...b, commission: -0.003 };
    let saved = apply(plan([position([aa])]), []);
    saved = apply(plan([position([bb])], saved), saved);
    expect(saved[0].pnl).toBe(39.99);
    expect(saved[0].fees).toBe(0.01);
  });

  it("unions all observations of a position in the same batch", () => {
    const result = plan([position([a]), position([b])]);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0].row).toMatchObject({ quantity: 0.2, pnl: 40 });
  });

  it("ignores JSONB object key ordering on replay", () => {
    const saved = apply(plan([position([a, b])]), []);
    const reorder = (v: unknown): unknown => Array.isArray(v) ? v.map(reorder) :
      v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, child]) => [k, reorder(child)])) : v;
    saved[0].import_metadata = reorder(saved[0].import_metadata) as Trade["import_metadata"];
    expect(plan([position([a, b])], saved)).toMatchObject({ duplicates: 1, updated: 0 });
  });

  it("does not downgrade SL, source or TP from a smaller stale snapshot", () => {
    const full = { ...position([a, b]), stop_loss: 2600, take_profit: 2700 };
    const saved = apply(plan([full]), []);
    const smaller = { ...position([a]), closed_deals: undefined, stop_loss: 0, take_profit: null };
    const result = planTradeImport([smaller], "screenshot", ["T:2001"], saved);
    const row = result.changes[0]?.row ?? saved[0];
    expect(row).toMatchObject({ pnl: 40, quantity: 0.2, stop_loss: 2600, take_profit: 2700, source: "broker_report" });
    expect(row.tags).not.toContain("sl-none");
  });

  it("does not confuse a new position ID with another position's closing-deal alias", () => {
    const saved = apply(plan([position([{ ...a, ticket: "3001" }])]), []);
    const other = { ...position([{ ...b, ticket: "4001", open_time: "2026.10.23 09:00:00", close_time: "2026.10.23 09:20:00" }]),
      ticket: "3001", open_time: "2026.10.23 09:00:00", close_time: "2026.10.23 09:20:00" };
    const result = plan([other], saved);
    expect(result).toMatchObject({ inserted: 1, updated: 0 });
    expect(apply(result, saved)).toHaveLength(2);
  });

  it("keeps the canonical position ID when a proven closing-deal screenshot is reimported", () => {
    const saved = apply(plan([position([a, b])]), []);
    const shot = { ...position([a]), closed_deals: undefined, ticket: a.ticket, ticket_kind: "deal" as const };
    const result = planTradeImport([shot], "screenshot", [`T:${a.ticket}`], saved);
    const current = apply(result, saved);
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ import_fingerprint: "T:2001", ticket: "2001", pnl: 40 });
    expect(plan([position([a, b])], current).inserted).toBe(0);
  });

  it("does not alias a typed position snapshot even when it looks like an earlier deal", () => {
    const saved = apply(plan([position([a])]), []);
    const another = { ...position([a]), closed_deals: undefined, ticket: a.ticket, ticket_kind: "position" as const };
    expect(plan([another], saved)).toMatchObject({ inserted: 1, updated: 0 });
  });

  it("rejects a deal ID colliding with an unrelated canonical position ID", () => {
    const saved = apply(plan([position([a])]), []);
    const deal = { ...position([b]), closed_deals: undefined, ticket: "2001", ticket_kind: "deal" as const };
    expect(() => planTradeImport([deal], "screenshot", ["T:2001"], saved)).toThrow("identitas lain");
  });

  it("preserves unselected unticketed legacy twins", () => {
    const twin = { ...position([a]), ticket: null, closed_deals: undefined, image: 1 };
    const prepared = withImportOccurrences([twin, twin]);
    const rows = toTradeRows(prepared, "screenshot").rows;
    const saved = rows.map((row, i) => ({ ...row, id: `twin-${i}`, updated_at: "old", import_metadata: null } as unknown as Trade));
    const result = planTradeImport(prepared, "screenshot", [rows[0].import_fingerprint!], saved);
    expect(result.removals).toEqual([]);
    expect(apply(result, saved)).toHaveLength(2);
  });

  it("blocks an uncertain screenshot-to-ticket link instead of inserting a duplicate", () => {
    const shot = { ...position([a]), ticket: null, closed_deals: undefined };
    const key = toTradeRows([shot], "screenshot").rows[0].import_fingerprint!;
    const saved = apply(planTradeImport([shot], "screenshot", [key], []), []);
    expect(() => plan([position([a])], saved)).toThrow(ImportConflictError);
  });

  it("retains a broker's displayed last exit when financial deal coverage is complete", () => {
    const snapshot = { ...position([a, b]), close_price: 2653 };
    const result = plan([snapshot]);
    expect(result.changes[0].row).toMatchObject({ pnl: 40, quantity: 0.2, exit_price: 2653 });
  });

  it("repairs legacy cost omissions using complete deal coverage", () => {
    const corrected = position([{ ...a, commission: -0.01 }, { ...b, commission: -0.01 }]);
    const old = { ...toTradeRows([position([a, b])], "broker_report").rows[0], id: "old", updated_at: "old" } as unknown as Trade;
    const result = plan([corrected], [old]);
    expect(result.changes[0].row).toMatchObject({ pnl: 39.98, fees: 0.02 });
  });

  it("preserves a supplied occurrence even when another batch row is invalid", () => {
    const twin = { ...position([a]), ticket: null, closed_deals: undefined, image: 1 };
    const original = withImportOccurrences([...Array.from({ length: 1000 }, () => twin), { ...twin, close_time: "invalid" }, twin]);
    const chunk = original.slice(1000), key = toTradeRows(chunk, "screenshot").rows[0].import_fingerprint!;
    expect(key.endsWith("#1000")).toBe(true);
    expect(planTradeImport(chunk, "screenshot", [key], []).inserted).toBe(1);
  });
});
