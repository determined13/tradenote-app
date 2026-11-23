import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Trade } from "@/lib/types/trade";
import { extractedTradeSchema, toTradeRows, withImportOccurrences, type ClosedDeal, type ExtractedTrade } from "./mt5";
import { parseStatement } from "./statement";
import { ImportConflictError, planTradeImport, type ImportPlan } from "./reconcile";

const conflictOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof ImportConflictError) return error;
    throw error;
  }
  throw new Error("expected an import conflict");
};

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

describe("resolving clashes with saved trades", () => {
  // A screenshot trade without a ticket, and an older reading of it saved with a different profit
  // (for example Rupiah read as 250 instead of 250000 before the IDR fix).
  const shot = (profit: number, over: Partial<ExtractedTrade> = {}) =>
    ({ ...position([a]), ticket: null, closed_deals: undefined, profit, ...over }) as ExtractedTrade;
  const saved = (t: ExtractedTrade, id: string, extra: Partial<Trade> = {}) =>
    ({ ...toTradeRows([t], "screenshot").rows[0], id, updated_at: `rev-${id}`, import_metadata: null, ...extra } as unknown as Trade);
  const keyOf = (t: ExtractedTrade) => toTradeRows([t], "screenshot").rows[0].import_fingerprint!;
  const planShots = (ts: ExtractedTrade[], history: Trade[], options: { replace?: [ExtractedTrade, string][]; keep?: string[] } = {}) =>
    planTradeImport(ts, "screenshot", ts.map(keyOf), history, {
      replace: new Map((options.replace ?? []).map(([t, id]) => [keyOf(t), id])),
      keep: new Set(options.keep ?? []),
    });

  it("lists the clash with the old reading, naming the one trade that may be overwritten", () => {
    const error = conflictOf(() => planShots([shot(250000)], [saved(shot(250), "old")]));
    expect(error.conflicts).toHaveLength(1);
    expect(error.conflicts[0]).toMatchObject({ fingerprint: keyOf(shot(250000)), replaceable: true });
    expect(error.conflicts[0].target?.id).toBe("old");
    expect(error.conflicts[0].incoming.pnl).toBe(250000);
    expect(error.message).toContain("1 trade bentrok");
    expect(error.message).toContain("nomor deal penghubungnya");
  });

  it("overwrites the old reading in place when chosen, keeping its stop loss, and nothing is deleted", () => {
    const history = [saved(shot(250, { stop_loss: 2640, take_profit: 2700 }), "old")];
    const result = planShots([shot(250000)], history, { replace: [[shot(250000), "old"]] });
    expect(result).toMatchObject({ inserted: 0, updated: 1, replaced: 1, removals: [] });
    expect(result.changes[0]).toMatchObject({ id: "old", expected_updated_at: "rev-old" });
    expect(result.changes[0].row).toMatchObject({ pnl: 250000, stop_loss: 2640, take_profit: 2700, import_fingerprint: keyOf(shot(250000)) });
    expect(result.changes[0].row.tags).not.toContain("sl-unknown");
    const after = apply(result, history);
    expect(after).toHaveLength(1);
    // Importing the same screenshot again is now a plain duplicate.
    expect(planShots([shot(250000)], after)).toMatchObject({ duplicates: 1, inserted: 0, updated: 0 });
  });

  it("ignores an approval that does not name the clash's target", () => {
    const error = conflictOf(() => planShots([shot(250000)], [saved(shot(250), "old")], { replace: [[shot(250000), "someone-else"]] }));
    expect(error.conflicts[0].target?.id).toBe("old");
  });

  it("never offers overwriting when another saved leg also looks related (split take-profits)", () => {
    // Two legs of one split entry: same open, TP1 closes earlier. Re-importing only TP2 (unchanged).
    const tp1 = saved({ ...position([a]), ticket: null, closed_deals: undefined }, "tp1");
    const tp2 = saved({ ...position([b]), ticket: null, closed_deals: undefined }, "tp2");
    const again = { ...position([b]), ticket: null, closed_deals: undefined } as ExtractedTrade;
    const error = conflictOf(() => planShots([again], [tp1, tp2], { replace: [[again, "tp1"]] }));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, target: null });
    expect(error.conflicts[0].old.map((t) => t.id)).toEqual(["tp1"]);
  });

  it("does not offer overwriting a saved trade two new trades both resemble", () => {
    const history = [saved(shot(250), "old")];
    const error = conflictOf(() => planShots([shot(250000), shot(260000)], history, { replace: [[shot(250000), "old"]] }));
    expect(error.conflicts).toHaveLength(2);
    expect(error.conflicts.every((c) => !c.replaceable && c.target === null)).toBe(true);
  });

  it("keeps a saved trade the user chose to keep for another clash", () => {
    const error = conflictOf(() => planShots([shot(250000)], [saved(shot(250), "old")], { replace: [[shot(250000), "old"]], keep: ["old"] }));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, target: null });
  });

  it("reports every clash of a batch at once, and overwrites only the ones chosen", () => {
    const later = { open_time: "2026.10.22 10:00:00", close_time: "2026.10.22 10:10:00" };
    const history = [saved(shot(250), "one"), saved(shot(-80, later), "two")];
    const batch = [shot(250000), shot(-80000, later)];
    const error = conflictOf(() => planShots(batch, history));
    expect(error.conflicts.map((c) => c.target?.id)).toEqual(["one", "two"]);
    // Overwrite the first, skip the second (left out of the batch, its old trade kept).
    const result = planTradeImport([batch[0]], "screenshot", [keyOf(batch[0])], history, {
      replace: new Map([[keyOf(batch[0]), "one"]]), keep: new Set(["two"]),
    });
    expect(result).toMatchObject({ updated: 1, replaced: 1, removals: [] });
    expect(apply(result, history).map((t) => t.pnl).sort((x, y) => x! - y!)).toEqual([-80, 250000]);
  });

  it("offers overwriting a report row too, so the screen can recommend keeping it", () => {
    const error = conflictOf(() => planShots([shot(250000)], [saved(shot(250), "report", { source: "broker_report" })]));
    expect(error.conflicts[0]).toMatchObject({ replaceable: true });
    expect(error.conflicts[0].target?.source).toBe("broker_report");
  });

  it("does not offer overwriting an old trade another trade of the batch already merges into", () => {
    // The first new trade is an exact copy of the saved one (merged); the second clashes with it.
    const history = [saved(shot(250), "old")];
    const error = conflictOf(() => planShots([shot(250), shot(250000)], history, { replace: [[shot(250000), "old"]] }));
    expect(error.conflicts).toHaveLength(1);
    expect(error.conflicts[0]).toMatchObject({ fingerprint: keyOf(shot(250000)), replaceable: false });
  });

  it("lets the user choose the new numbers for the same ticket", () => {
    const first = { ...position([a]), closed_deals: undefined };
    const history = apply(plan([first]), []);
    const corrected = { ...first, profit: 11 };
    const error = conflictOf(() => plan([corrected], history));
    expect(error.conflicts[0]).toMatchObject({ replaceable: true });
    const result = planTradeImport([corrected], "broker_report", ["T:2001"], history, { replace: new Map([["T:2001", history[0].id]]) });
    expect(result).toMatchObject({ updated: 1, replaced: 1, removals: [] });
    expect(apply(result, history)).toMatchObject([{ id: history[0].id, pnl: 11 }]);
  });

  it("never offers overwriting a different position that merely shares the ticket key", () => {
    const other = saved({ ...position([a]), symbol: "EURUSD", ticket: "2001" } as ExtractedTrade, "eur", { import_fingerprint: "T:2001" });
    const error = conflictOf(() => plan([{ ...position([a]), closed_deals: undefined }], [other]));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, target: null });
  });

  it("does not call two positions closed together the same trade when their open times differ", () => {
    // Same lot, entry, exit and close second ("close all"), but opened an hour apart.
    const history = [saved(shot(250, { open_time: "2026.10.22 08:00:00" }), "other")];
    const error = conflictOf(() => planShots([shot(250000)], history, { replace: [[shot(250000), "other"]] }));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, target: null });
  });

  it("does not call trades with different tickets the same trade", () => {
    const history = [saved(shot(250, { ticket: "7001" }), "t7001")];
    const next = shot(250000, { ticket: "7002" });
    const error = conflictOf(() => planShots([next], history, { replace: [[next, "t7001"]] }));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, target: null });
  });

  it("does not offer overwriting a different position that shares the ticket number", () => {
    const first = { ...position([a]), closed_deals: undefined, ticket: "5001" };
    const history = apply(plan([first]), []);
    const other = { ...first, open_price: 2600, open_time: "2026.10.20 08:00:00", close_time: "2026.10.20 09:00:00", profit: 5 };
    const error = conflictOf(() => plan([other], history));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, target: null });
  });

  it("does not offer overwriting a trade with a reading that covers only part of it", () => {
    // Saved from two closing deals; the new reading has only the first, with a changed commission.
    const history = apply(plan([position([a, b])]), []);
    const error = conflictOf(() => plan([position([{ ...a, commission: -3.5 }])], history));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, target: null });
    expect(error.message).toContain("Nomor deal sama memiliki angka yang berbeda");
  });

  it("keeps every deal alias of the trade it overwrites", () => {
    const history = apply(plan([position([a, b])]), []);
    const corrected = position([{ ...a, commission: -0.5 }, { ...b, commission: -0.5 }]);
    const error = conflictOf(() => plan([corrected], history));
    expect(error.conflicts[0]).toMatchObject({ replaceable: true });
    const result = planTradeImport([corrected], "broker_report", ["T:2001"], history, { replace: new Map([["T:2001", history[0].id]]) });
    expect(result).toMatchObject({ updated: 1, replaced: 1, removals: [] });
    expect(result.changes[0].row.pnl).toBe(39);
    const evidence = result.changes[0].row.import_metadata as { aliases: string[] };
    expect(evidence.aliases).toEqual(expect.arrayContaining(["T:1002", "T:1003", "T:2001"]));
  });

  it("keeps the saved stop loss when the new reading only says the trade closed at its SL", () => {
    const first = { ...position([a]), closed_deals: undefined, stop_loss: 2640, take_profit: 2700 };
    const history = apply(plan([first]), []);
    const closedBySl = { ...position([{ ...a, profit: 9 }]), stop_loss: null, close_reason: "sl" as const };
    const error = conflictOf(() => plan([closedBySl], history));
    expect(error.conflicts[0]).toMatchObject({ replaceable: true });
    const result = planTradeImport([closedBySl], "broker_report", ["T:2001"], history, { replace: new Map([["T:2001", history[0].id]]) });
    expect(result.changes[0].row).toMatchObject({ pnl: 9, stop_loss: 2640, take_profit: 2700 });
    expect(result.changes[0].row.tags).toEqual(["sl"]);
  });

  it("never lets a reading without an open time overwrite a trade that shows one", () => {
    // Collapsed MT5 rows show only the close time; the saved trade knows when it opened.
    const history = [saved(shot(250, { open_time: "2026.10.22 08:15:00" }), "old")];
    const collapsed = shot(250000, { open_time: null });
    const error = conflictOf(() => planShots([collapsed], history, { replace: [[collapsed, "old"]] }));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, target: null });
  });

  it("never lets a reading without a ticket overwrite a trade that has one", () => {
    const history = [saved(shot(250, { ticket: "2001" }), "ticketed")];
    const ticketless = shot(250000);
    const error = conflictOf(() => planShots([ticketless], history, { replace: [[ticketless, "ticketed"]] }));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, target: null });
  });

  it("does not offer another leg whose old key equals this position's ticket", () => {
    // An older app keyed leg 1 by its closing deal 1002; position 1002 is leg 2 of the same entry.
    const leg1 = saved({ ...position([a]), closed_deals: undefined, ticket: "1002" }, "leg1", { import_fingerprint: "T:1002", source: "broker_report" });
    const leg2 = { ...position([b]), closed_deals: undefined, ticket: "1002", ticket_kind: "position" as const };
    const error = conflictOf(() => planTradeImport([leg2], "broker_report", ["T:1002"], [leg1], { replace: new Map([["T:1002", "leg1"]]) }));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, target: null });
  });

  it("keeps the saved stop loss when the same approved batch is sent again", () => {
    const first = { ...position([a]), closed_deals: undefined, stop_loss: 2640, take_profit: 2700 };
    const history = apply(plan([first]), []);
    const closedBySl = { ...position([{ ...a, profit: 9 }]), stop_loss: null, close_reason: "sl" as const };
    const options = { replace: new Map([["T:2001", history[0].id]]) };
    const after = apply(planTradeImport([closedBySl], "broker_report", ["T:2001"], history, options), history);
    expect(after[0]).toMatchObject({ pnl: 9, stop_loss: 2640 });
    // The next round (or a retry) plans the same batch with the same approval: nothing changes.
    const again = planTradeImport([closedBySl], "broker_report", ["T:2001"], after, options);
    expect(again).toMatchObject({ duplicates: 1, updated: 0, changes: [] });
  });

  it("keeps contradictions inside the new data unresolvable", () => {
    const error = conflictOf(() => plan([position([a]), position([{ ...a, profit: 99 }])]));
    expect(error.conflicts[0]).toMatchObject({ replaceable: false, old: [], target: null });
    expect(error.message).toContain("Nomor deal sama memiliki angka yang berbeda");
    expect(error.message).toContain("Tidak ada data batch ini yang diubah");
  });
});
