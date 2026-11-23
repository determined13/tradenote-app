// Reconcile immutable closing deals, position snapshots, and pre-migration rows.
// This module is pure. Applying the plan is a separate atomic database operation.
import type { Json } from "@/lib/types/database";
import type { Trade, TradeSource } from "@/lib/types/trade";
import { parseMt5Time, toTradeRows, withImportOccurrences, type ExtractedTrade, type ImportRow } from "./mt5";

type Component = NonNullable<ExtractedTrade["closed_deals"]>[number];
type Economics = {
  entry_price: number; exit_price: number; quantity: number;
  fees: number; pnl: number; swap: number; opened_at: string; closed_at: string;
};
type Evidence = { version: 1; components: Component[]; snapshot: Economics | null; aliases: string[] };
export type ImportChange = { id: string | null; expected_updated_at: string | null; row: ImportRow & { import_metadata: Json } };
export type ImportPlan = {
  changes: ImportChange[];
  removals: { id: string; expected_updated_at: string }[];
  inserted: number; updated: number; duplicates: number;
  /** Saved trades overwritten in place with the new reading, as the user chose (included in `updated`). */
  replaced: number;
};

/** A new trade that clashes with saved history, for the user to resolve. */
export type ImportConflict = {
  /** Identity of the new trade (its import fingerprint). */
  fingerprint: string;
  reason: string;
  incoming: ImportRow;
  /** Saved trades it clashes with, for display. */
  old: Trade[];
  /** The one saved trade that is clearly the same trade and may be overwritten, when there is one. */
  target: Trade | null;
  /** `target` can be overwritten: nothing else in the batch uses it and the user did not keep it. */
  replaceable: boolean;
};

/** Options for planTradeImport. */
export type PlanOptions = {
  /**
   * New trade fingerprint -> id of the saved trade the user chose to overwrite
   * with it. Honoured only when that id is the clash's replaceable target.
   */
  replace?: ReadonlyMap<string, string>;
  /** Saved trade ids the user chose to keep (they skipped a clash naming them); never overwritten. */
  keep?: ReadonlySet<string>;
};

const DEFAULT_DETAIL = "Data posisi tidak cukup untuk digabung dengan riwayat yang sudah tersimpan.";
const NO_CHANGE = "Tidak ada data batch ini yang diubah. Gunakan laporan Deals lengkap yang mencakup pembukaan dan seluruh penutupan posisi, atau tinjau data lama terlebih dahulu.";

export class ImportConflictError extends Error {
  /** The specific reason, without the advice around it. */
  readonly detail: string;
  /** Saved trades involved in this conflict, when it comes from the history. */
  readonly involved: Trade[];
  /** The one saved trade that is clearly the same trade, when there is exactly one. */
  readonly target: Trade | null;
  /** Every conflict of the batch, when the whole plan was checked. */
  readonly conflicts: ImportConflict[];

  constructor(
    detail = DEFAULT_DETAIL,
    { involved = [], target = null, conflicts = [] }: { involved?: Trade[]; target?: Trade | null; conflicts?: ImportConflict[] } = {},
  ) {
    const reasons = [...new Set(conflicts.map((c) => c.reason))].join(" ");
    super(conflicts.some((c) => c.replaceable)
      ? `${conflicts.length} trade bentrok dengan trade lama di akun ini. ${reasons} Belum ada data yang diubah: pilih untuk tiap trade apakah trade lama diganti, atau trade baru dilewati.`
      : `${reasons || detail} ${NO_CHANGE}`);
    this.name = "ImportConflictError";
    this.detail = detail;
    this.involved = involved;
    this.target = target;
    this.conflicts = conflicts;
  }
}

const round = (n: number, digits = 2) => Number(n.toFixed(digits));
const sameTime = (a: string, b: string) => Date.parse(a) === Date.parse(b);
const near = (a: number, b: number, tolerance = 0.0000001) => Math.abs(a - b) <= tolerance;
const stableJson = (value: unknown): string => JSON.stringify(value, (_key, child) =>
  child && typeof child === "object" && !Array.isArray(child)
    ? Object.fromEntries(Object.entries(child).sort(([a], [b]) => a.localeCompare(b))) : child);

function economics(row: ImportRow | Trade): Economics {
  if (!row.closed_at || !row.opened_at || row.exit_price == null || row.pnl == null) throw new ImportConflictError();
  return {
    entry_price: row.entry_price, exit_price: row.exit_price, quantity: row.quantity,
    fees: row.fees ?? 0, pnl: row.pnl, swap: row.swap ?? 0,
    opened_at: row.opened_at, closed_at: row.closed_at,
  };
}

function sameEconomics(a: Economics, b: Economics) {
  return near(a.entry_price, b.entry_price) && near(a.exit_price, b.exit_price) && near(a.quantity, b.quantity) &&
    near(a.fees, b.fees, 0.011) && near(a.pnl, b.pnl, 0.011) && near(a.swap, b.swap, 0.011) &&
    sameTime(a.opened_at, b.opened_at) && sameTime(a.closed_at, b.closed_at);
}

function sameCoverage(a: Economics, b: Economics) {
  return near(a.quantity, b.quantity) && sameTime(a.opened_at, b.opened_at) && sameTime(a.closed_at, b.closed_at);
}

function componentEconomics(c: Component): Economics {
  const opened_at = parseMt5Time(c.open_time), closed_at = parseMt5Time(c.close_time);
  if (!opened_at || !closed_at) throw new ImportConflictError("Waktu deal tidak valid.");
  return {
    entry_price: c.open_price, exit_price: c.close_price, quantity: c.volume,
    // Allocate fractional opening costs without rounding each partial close.
    // Round once after aggregating, exactly as the parser does for the position.
    fees: Math.abs(c.commission), swap: c.swap,
    pnl: c.profit + c.swap - Math.abs(c.commission), opened_at, closed_at,
  };
}

function combine(rows: Economics[]): Economics {
  const quantity = rows.reduce((s, r) => s + r.quantity, 0);
  if (!(quantity > 0)) throw new ImportConflictError();
  return {
    quantity: round(quantity, 8),
    entry_price: round(rows.reduce((s, r) => s + r.entry_price * r.quantity, 0) / quantity, 8),
    exit_price: round(rows.reduce((s, r) => s + r.exit_price * r.quantity, 0) / quantity, 8),
    fees: round(rows.reduce((s, r) => s + r.fees, 0)),
    swap: round(rows.reduce((s, r) => s + r.swap, 0)),
    pnl: round(rows.reduce((s, r) => s + r.pnl, 0)),
    opened_at: rows.reduce((a, r) => Date.parse(r.opened_at) < Date.parse(a) ? r.opened_at : a, rows[0].opened_at),
    closed_at: rows.reduce((a, r) => Date.parse(r.closed_at) > Date.parse(a) ? r.closed_at : a, rows[0].closed_at),
  };
}

function readEvidence(row: Trade): Evidence | null {
  const value = row.import_metadata;
  if (value == null) return null;
  if (typeof value !== "object" || Array.isArray(value) || value.version !== 1 || !Array.isArray(value.components) || !Array.isArray(value.aliases)) {
    throw new ImportConflictError("Bukti impor lama tidak dikenali.");
  }
  return value as unknown as Evidence;
}

function componentFitsLegacy(row: Trade, c: Component) {
  const e = economics(row), candidate = componentEconomics(c);
  // Older parsers omitted Fee, so geometry + the exact old closing-deal ID are
  // used to recognise the record; its corrected costs come from the new report.
  return near(e.quantity, candidate.quantity) && near(e.entry_price, candidate.entry_price) &&
    near(e.exit_price, candidate.exit_price) && sameTime(e.opened_at, candidate.opened_at) && sameTime(e.closed_at, candidate.closed_at);
}

function samePosition(a: ImportRow, b: Trade) {
  return a.symbol.toUpperCase() === b.symbol.toUpperCase() && a.direction === b.direction;
}

function strongestSnapshot(previous: Economics | null, next: Economics): Economics {
  if (!previous) return next;
  if (sameEconomics(previous, next)) return previous;
  if (next.quantity < previous.quantity - 1e-8 && Date.parse(next.closed_at) <= Date.parse(previous.closed_at)) return previous;
  if (next.quantity > previous.quantity + 1e-8 && Date.parse(next.closed_at) >= Date.parse(previous.closed_at) &&
      Date.parse(next.opened_at) <= Date.parse(previous.opened_at)) return next;
  throw new ImportConflictError("Dua ringkasan posisi berbeda tanpa rincian deal yang membuktikan cakupannya.");
}

function derive(components: Component[], snapshot: Economics | null): { value: Economics; snapshot: Economics | null } {
  if (!components.length) {
    if (!snapshot) throw new ImportConflictError();
    return { value: snapshot, snapshot };
  }
  const parts = components.map(componentEconomics);
  if (!snapshot) return { value: combine(parts), snapshot: null };
  const cutoff = Date.parse(snapshot.closed_at);
  const prefix = parts.filter((r) => Date.parse(r.closed_at) <= cutoff);
  if (prefix.length) {
    const covered = combine(prefix);
    if (sameCoverage(covered, snapshot) &&
      near(covered.pnl - covered.swap + covered.fees, snapshot.pnl - snapshot.swap + snapshot.fees, 0.011)) {
      // The exact position/deal coverage can correct fees omitted by an older
      // parser. Positions sometimes display the final exit rather than VWAP;
      // preserve those displayed prices while retaining full deal evidence.
      snapshot = { ...snapshot, fees: covered.fees, pnl: covered.pnl, swap: covered.swap };
      const value = combine(parts);
      return { value: sameCoverage(value, snapshot)
        ? { ...value, entry_price: snapshot.entry_price, exit_price: snapshot.exit_price } : value, snapshot };
    }
  }
  // A position snapshot can cover more deals than this report supplies. Never
  // overwrite it with a smaller slice; only append closes strictly after it.
  if (prefix.length && combine(prefix).quantity >= snapshot.quantity - 1e-8) {
    throw new ImportConflictError("Rincian deal bertentangan dengan ringkasan posisi yang sudah tersimpan.");
  }
  const after = parts.filter((r) => Date.parse(r.closed_at) > Date.parse(snapshot.closed_at));
  return { value: after.length ? combine([snapshot, ...after]) : snapshot, snapshot };
}


/** A reading shows a real open time (screenshots without one use the close time). */
const showsOpen = (e: Economics) => !sameTime(e.opened_at, e.closed_at);

/**
 * Nothing tells a saved trade and a new reading apart: same entry, open times
 * agree when both readings show one, and tickets agree when both have one.
 */
function sameIdentity(saved: Trade, savedNumbers: Economics, row: ImportRow, next: Economics) {
  const openAgrees = !showsOpen(savedNumbers) || !showsOpen(next) || sameTime(savedNumbers.opened_at, next.opened_at);
  const ticketAgrees = !saved.ticket || !row.ticket || saved.ticket === row.ticket;
  return near(savedNumbers.entry_price, next.entry_price) && openAgrees && ticketAgrees;
}

type Bucket = { row: ImportRow; trade: ExtractedTrade; observations: { row: ImportRow; trade: ExtractedTrade }[] };
type BucketPlan = {
  change: ImportChange | null;
  removals: ImportPlan["removals"];
  /** Saved trades this plan writes to or merges; no other trade of the batch may use them. */
  claims: string[];
  kind: "inserted" | "updated" | "duplicate";
};

/**
 * Plans one new position against the saved history.
 *
 * `adopt`: a saved trade the user chose to overwrite with this new reading
 * (the same trade, read with different numbers). It is updated in place with
 * the new numbers; its stop loss, take profit and tags are kept where the new
 * reading has none. Without `adopt` the plan is the regular reconciliation.
 *
 * On a conflict the error lists the saved trades involved. It names a
 * `target` only when exactly one saved trade is clearly the same trade:
 * - same symbol, direction, entry, exit, size and close time, with no other
 *   saved trade matching (not even a partial-close look-alike), or
 * - the same ticket identity whose numbers disagree with the new reading,
 * and only when the new readings agree with each other.
 */
function planBucket(
  fingerprint: string,
  bucket: Bucket,
  existing: Trade[],
  claimed: ReadonlySet<string>,
  adopt: Trade | null,
  /** Id of the saved trade the user approved overwriting with this reading, if any. */
  approved?: string,
): BucketPlan {
  const touched = new Set<Trade>();
  const watch = <T,>(saved: Trade, check: () => T): T => {
    try {
      return check();
    } catch (error) {
      touched.add(saved);
      throw error;
    }
  };
  // When overwriting a saved trade, every other check runs as if it were gone.
  const pool = adopt ? existing.filter((saved) => saved.id !== adopt.id) : existing;
  try {
    let row = bucket.row;
    const ticketKind = bucket.observations.some((o) => o.trade.ticket_kind === "position") ? "position" :
      bucket.observations.some((o) => o.trade.ticket_kind === "deal") ? "deal" : null;
    const incomingById = new Map<string, Component>();
    const observedSnapshots: Economics[] = [];
    for (const observation of bucket.observations) {
      const deals = observation.trade.closed_deals ?? [];
      for (const c of deals) {
        const previous = incomingById.get(c.ticket);
        if (previous && !sameEconomics(componentEconomics(previous), componentEconomics(c))) throw new ImportConflictError("Nomor deal sama memiliki angka yang berbeda.");
        if (!previous) incomingById.set(c.ticket, c);
      }
      if (!deals.length || !sameEconomics(economics(observation.row), combine(deals.map(componentEconomics)))) observedSnapshots.push(economics(observation.row));
    }
    const incoming = [...incomingById.values()];
    if (incoming.length && !observedSnapshots.length) row = { ...row, ...combine(incoming.map(componentEconomics)) };
    const aliases = new Set([fingerprint, ...incoming.map((c) => `T:${c.ticket}`)]);
    // The new trade's numbers, computed outside the per-record checks so an
    // error is only ever blamed on a saved record when it comes from that record.
    const rowEconomics = economics(row);
    /** The new readings agree with each other (only used to decide what may be offered for replacing). */
    const selfConsistent = () => {
      try {
        const parts = [...incoming].sort((a, b) => a.ticket.localeCompare(b.ticket));
        let own: Economics | null = null;
        for (const next of observedSnapshots) {
          const known = parts.length ? derive(parts, own).value : own;
          if (!known || next.quantity >= known.quantity - 1e-8) own = strongestSnapshot(own, next);
        }
        if (parts.length || own) derive(parts, own);
        return true;
      } catch {
        return false;
      }
    };
    /**
     * Overwriting `saved` with this reading loses nothing it knows: the reading
     * is at least as large, brings every closing deal the saved trade has,
     * shows an open time if the saved trade does, and has a ticket if it does.
     */
    const covers = (saved: Trade) => {
      try {
        const evidence = readEvidence(saved);
        return rowEconomics.quantity >= saved.quantity - 1e-8 &&
          (evidence?.components ?? []).every((c) => incomingById.has(c.ticket)) &&
          (showsOpen(rowEconomics) || !showsOpen(economics(saved))) &&
          (!saved.ticket || row.ticket != null);
      } catch {
        return false;
      }
    };
    const stable = pool.filter((saved) => watch(saved, () => {
      if (!saved.import_fingerprint || saved.source === "manual" || !samePosition(row, saved)) return false;
      const evidence = readEvidence(saved);
      if (saved.import_fingerprint === fingerprint) {
        if (ticketKind === "deal" && evidence && !evidence.components.some((c) =>
          `T:${c.ticket}` === fingerprint && sameEconomics(componentEconomics(c), rowEconomics))) return false;
        if (!evidence && (!sameTime(saved.opened_at, row.opened_at!) || !near(saved.entry_price, row.entry_price))) {
          throw new ImportConflictError("Nomor lama bertabrakan dengan posisi lain; identitasnya perlu ditinjau.");
        }
        return true;
      }
      if (evidence) {
        // A closing-deal number can equal an unrelated position number. Only
        // resolve a screenshot's untyped ticket when its exact deal agrees.
        return ticketKind === "deal" && !incoming.length && evidence.aliases.includes(fingerprint) && evidence.components.some((c) =>
          `T:${c.ticket}` === fingerprint && sameEconomics(componentEconomics(c), rowEconomics));
      }
      if (aliases.has(saved.import_fingerprint)) {
        const component = incoming.find((c) => `T:${c.ticket}` === saved.import_fingerprint);
        return component ? componentFitsLegacy(saved, component) : false;
      }
      // Old screenshots used minute-granularity fingerprints, or lacked a
      // ticket later supplied by a report. Only an exact economic match is safe.
      return false;
    }));
    stable.forEach((saved) => touched.add(saved));
    const geometric = stable.length || !fingerprint.startsWith("S|") ? [] : pool.filter((saved) => watch(saved, () =>
      saved.import_metadata == null && saved.import_fingerprint?.startsWith("S|") === true && samePosition(row, saved) &&
      sameEconomics(rowEconomics, economics(saved))));
    geometric.forEach((saved) => touched.add(saved));
    if (geometric.length > 1) throw new ImportConflictError("Beberapa trade tanpa tiket terlihat identik; tidak aman menggabungkannya otomatis.");
    const candidates = stable.length ? stable : geometric;
    const sameKey = pool.filter((saved) => saved.import_fingerprint === fingerprint);
    if (!candidates.length && sameKey.length) {
      sameKey.forEach((saved) => touched.add(saved));
      throw new ImportConflictError("Nomor tiket ini bertabrakan dengan identitas lain di riwayat akun.");
    }
    // An old closing-deal ticket may be the same trade under a different ID.
    // Without source evidence, neither merging nor inserting is safe.
    // "strong": clearly the same trade (only its numbers may differ); "weak":
    // only a partial-close look-alike, which may be a different leg.
    const strong = new Set<Trade>();
    const unresolved = pool.filter((saved) => watch(saved, () => {
      if (candidates.includes(saved) || !saved.import_fingerprint ||
        saved.source === "manual" || !samePosition(row, saved)) return false;
      const strip = (key: string) => key.replace(/#\d+$/, "");
      if (fingerprint.startsWith("S|") && saved.import_fingerprint.startsWith("S|") &&
        strip(fingerprint) === strip(saved.import_fingerprint)) return false;
      if (saved.import_metadata != null && !saved.import_fingerprint.startsWith("S|") && !fingerprint.startsWith("S|")) {
        // A known position ID is independent of someone else's closing-deal
        // alias. Untyped screenshots cannot safely make that distinction.
        if (ticketKind === "position" || incoming.length) return false;
        const evidence = readEvidence(saved);
        return evidence?.aliases.includes(fingerprint) === true && evidence.components.some((c) =>
          `T:${c.ticket}` === fingerprint && sameEconomics(componentEconomics(c), rowEconomics));
      }
      const old = economics(saved), next = rowEconomics;
      if (!near(old.entry_price, next.entry_price)) return false;
      if (sameEconomics(old, next) ||
        (sameTime(old.closed_at, next.closed_at) && near(old.exit_price, next.exit_price) && near(old.quantity, next.quantity))) {
        // Same numbers can still be two positions closed together (for example "close all"):
        // only call it the same trade when open time and ticket do not tell them apart.
        if (sameIdentity(saved, old, row, next)) strong.add(saved);
        return true;
      }
      return sameTime(old.opened_at, next.opened_at) && Date.parse(old.closed_at) <= Date.parse(next.closed_at) && old.quantity <= next.quantity;
    }));
    if (unresolved.length) {
      const only = unresolved.length === 1 && strong.has(unresolved[0]) && !candidates.length ? unresolved[0] : null;
      throw new ImportConflictError("Ada catatan versi lama yang mungkin mewakili posisi yang sama, tetapi nomor deal penghubungnya tidak tersedia.", {
        involved: unresolved,
        target: only && covers(only) && selfConsistent() ? only : null,
      });
    }
    if (adopt && candidates.length) {
      throw new ImportConflictError("Trade ini juga cocok dengan trade lama lain, jadi tidak aman mengganti satu saja.", { involved: [adopt, ...candidates] });
    }
    if (candidates.some((r) => claimed.has(r.id))) throw new ImportConflictError("Satu catatan lama cocok dengan lebih dari satu transaksi baru.");
    const primary = adopt ?? candidates.find((r) => r.import_fingerprint === fingerprint) ?? candidates[0] ?? null;
    // Overwriting gives the trade the new reading's identity; otherwise a saved trade with evidence keeps its own.
    const canonicalFingerprint = !adopt && primary && readEvidence(primary) ? primary.import_fingerprint! : fingerprint;
    if (adopt?.import_fingerprint) aliases.add(adopt.import_fingerprint);
    if (adopt) readEvidence(adopt)?.aliases.forEach((alias) => aliases.add(alias));
    const all = new Map<string, Component>();
    let snapshot: Economics | null = null;
    const add = (c: Component) => {
      const previous = all.get(c.ticket);
      if (previous && !sameEconomics(componentEconomics(previous), componentEconomics(c))) throw new ImportConflictError("Nomor deal sama memiliki angka yang berbeda.");
      if (!previous) all.set(c.ticket, c);
    };
    let components: Component[];
    let derived: { value: Economics; snapshot: Economics | null };
    try {
      for (const saved of candidates) {
        const evidence = readEvidence(saved);
        if (evidence) {
          evidence.components.forEach(add);
          evidence.aliases.forEach((alias) => aliases.add(alias));
          if (evidence.snapshot) snapshot = strongestSnapshot(snapshot, evidence.snapshot);
        } else {
          const oldComponent = incoming.find((c) => `T:${c.ticket}` === saved.import_fingerprint && componentFitsLegacy(saved, c));
          if (oldComponent) add(oldComponent);
          else snapshot = strongestSnapshot(snapshot, economics(saved));
          aliases.add(saved.import_fingerprint!);
        }
      }
      incoming.forEach(add);
      for (const next of observedSnapshots) {
        // An already complete deal history is stronger than a smaller snapshot.
        const known = all.size ? derive([...all.values()], snapshot).value : snapshot;
        if (!known || next.quantity >= known.quantity - 1e-8) snapshot = strongestSnapshot(snapshot, next);
      }
      components = [...all.values()].sort((a, b) => a.ticket.localeCompare(b.ticket));
      derived = derive(components, snapshot);
    } catch (error) {
      // The saved trade with this very identity disagrees with the new reading:
      // the user may choose which numbers to keep.
      if (error instanceof ImportConflictError && !adopt && candidates.length === 1 &&
        candidates[0].import_fingerprint === fingerprint && selfConsistent()) {
        const same = candidates[0];
        let identical = false;
        try {
          const before = economics(same);
          identical = sameIdentity(same, before, row, rowEconomics) &&
            Date.parse(rowEconomics.closed_at) >= Date.parse(before.closed_at) &&
            (rowEconomics.quantity > before.quantity + 1e-8 || sameTime(rowEconomics.closed_at, before.closed_at));
        } catch {
          identical = false;
        }
        throw new ImportConflictError(error.detail, { involved: candidates, target: identical && covers(same) ? same : null });
      }
      throw error;
    }
    const evidence: Evidence = { version: 1, components, snapshot: derived.snapshot, aliases: [...aliases].sort() };
    const oldTags = primary?.tags ?? [];
    // When overwriting, the new reading is what the user chose: keep its numbers
    // and source, and only fill in what it does not show (stop loss, take profit).
    const stale = !adopt && primary && (row.quantity < primary.quantity - 1e-8 ||
      Date.parse(row.closed_at!) < Date.parse(primary.closed_at!));
    if (stale) {
      row = { ...row, stop_loss: primary.stop_loss, take_profit: primary.take_profit,
        tags: primary.tags, source: primary.source };
    }
    if (!adopt && primary?.source === "broker_report" && row.source === "screenshot") {
      row = { ...row, source: "broker_report" };
      if (primary.stop_loss != null || oldTags.includes("sl-none")) {
        row = { ...row, stop_loss: primary.stop_loss, take_profit: primary.take_profit, tags: primary.tags };
      }
    }
    // A reading that only says "closed by SL" does not know the SL price; when
    // overwriting, keep the saved one rather than erasing it.
    // Also when this is the approved trade met again (the next round or a retry of the same import).
    const keepSavedSl = adopt != null || (approved != null && primary?.id === approved);
    const slKnown = row.stop_loss != null || row.tags?.includes("sl-none") || (!keepSavedSl && row.tags?.includes("sl"));
    const tags = [...new Set([...oldTags.filter((t) => !["sl-unknown", "sl-none"].includes(t)), ...(row.tags ?? [])])];
    if (!slKnown && (primary?.stop_loss != null || oldTags.includes("sl-none"))) {
      tags.splice(0, tags.length, ...tags.filter((t) => t !== "sl-unknown"), ...(oldTags.includes("sl-none") ? ["sl-none"] : []));
    }
    const merged: ImportRow & { import_metadata: Json } = {
      ...row, ...derived.value,
      stop_loss: slKnown ? row.stop_loss : primary?.stop_loss ?? null,
      take_profit: row.take_profit ?? primary?.take_profit ?? null,
      tags, import_metadata: evidence as unknown as Json,
      import_fingerprint: canonicalFingerprint,
      ticket: !adopt && primary && canonicalFingerprint !== fingerprint ? primary.ticket : row.ticket,
    };
    if (!adopt && primary && candidates.length === 1 && primary.import_fingerprint === canonicalFingerprint && sameEconomics(economics(primary), derived.value) &&
      stableJson(primary.import_metadata) === stableJson(merged.import_metadata) &&
      JSON.stringify(primary.tags) === JSON.stringify(tags) && primary.stop_loss === merged.stop_loss && primary.take_profit === merged.take_profit) {
      return { change: null, removals: [], claims: candidates.map((r) => r.id), kind: "duplicate" };
    }
    return {
      change: { id: primary?.id ?? null, expected_updated_at: primary?.updated_at ?? null, row: merged },
      removals: candidates.filter((saved) => saved.id !== primary?.id).map((saved) => ({ id: saved.id, expected_updated_at: saved.updated_at })),
      claims: [...(adopt ? [adopt.id] : []), ...candidates.map((r) => r.id)],
      kind: primary ? "updated" : "inserted",
    };
  } catch (error) {
    if (error instanceof ImportConflictError && !error.involved.length && touched.size) {
      throw new ImportConflictError(error.detail, { involved: [...touched] });
    }
    throw error;
  }
}

/**
 * Build a complete plan before writing anything. Conflicts reject the batch,
 * listing every clash at once. A clash whose saved trade is clearly the same
 * trade can be resolved by the user: that one saved trade (named by id) is
 * updated in place with the new reading, its previous version archived.
 */
export function planTradeImport(
  trades: ExtractedTrade[],
  source: TradeSource,
  include: string[],
  existing: Trade[],
  options: PlanOptions = {},
): ImportPlan {
  const selected = new Set(include);
  // The UI assigns occurrences before slicing into save batches. Do not reset
  // those identities at a batch boundary.
  const fallback = withImportOccurrences(trades);
  const prepared = trades.map((t, i) => t.ticket || t.occurrence != null ? t : fallback[i]);
  const byFingerprint = new Map<string, Bucket>();
  for (const trade of prepared) {
    const row = toTradeRows([trade], source).rows[0];
    if (!row?.import_fingerprint || !selected.has(row.import_fingerprint)) continue;
    const prev = byFingerprint.get(row.import_fingerprint);
    const observations = [...(prev?.observations ?? []), { row, trade }];
    const prefer = !prev || row.quantity > prev.row.quantity ||
      (row.quantity === prev.row.quantity && prev.trade.stop_loss == null && trade.stop_loss != null);
    byFingerprint.set(row.import_fingerprint, prefer ? { row, trade, observations } : { ...prev, observations });
  }
  const plan: ImportPlan = { changes: [], removals: [], inserted: 0, updated: 0, duplicates: 0, replaced: 0 };
  const claimed = new Set<string>();
  const commit = (result: BucketPlan) => {
    result.claims.forEach((id) => claimed.add(id));
    if (result.change) plan.changes.push(result.change);
    plan.removals.push(...result.removals);
    if (result.kind === "duplicate") plan.duplicates++;
    else if (result.kind === "updated") plan.updated++;
    else plan.inserted++;
  };

  // Pass 1: every position against the history as saved, exactly as without any choices.
  const failed: { fingerprint: string; bucket: Bucket; error: ImportConflictError }[] = [];
  for (const [fingerprint, bucket] of byFingerprint) {
    try {
      commit(planBucket(fingerprint, bucket, existing, claimed, null, options.replace?.get(fingerprint)));
    } catch (error) {
      if (!(error instanceof ImportConflictError)) throw error;
      failed.push({ fingerprint, bucket, error });
    }
  }

  if (failed.length) {
    // A saved trade may be overwritten only through the one clash that names it,
    // and only when nothing else in this batch uses it and the user did not keep it.
    const mentions = new Map<string, number>();
    for (const { error } of failed) {
      const named = new Set([...error.involved, ...(error.target ? [error.target] : [])].map((saved) => saved.id));
      for (const id of named) mentions.set(id, (mentions.get(id) ?? 0) + 1);
    }
    const conflicts: ImportConflict[] = [];
    for (const { fingerprint, bucket, error } of failed) {
      const target = error.target;
      const replaceable = target != null && target.source !== "manual" && !claimed.has(target.id) &&
        mentions.get(target.id) === 1 && !options.keep?.has(target.id);
      if (replaceable && options.replace?.get(fingerprint) === target.id) {
        try {
          commit(planBucket(fingerprint, bucket, existing, claimed, target));
          plan.replaced++;
          continue;
        } catch (retry) {
          if (!(retry instanceof ImportConflictError)) throw retry;
          const old = [target, ...retry.involved.filter((saved) => saved.id !== target.id)];
          conflicts.push({ fingerprint, reason: retry.detail, incoming: bucket.row, old, target: null, replaceable: false });
          continue;
        }
      }
      conflicts.push({ fingerprint, reason: error.detail, incoming: bucket.row, old: error.involved, target: replaceable ? target : null, replaceable });
    }
    if (conflicts.length) throw new ImportConflictError(conflicts[0].reason, { conflicts });
  }
  plan.removals = [...new Map(plan.removals.map((r) => [r.id, r])).values()];
  return plan;
}
