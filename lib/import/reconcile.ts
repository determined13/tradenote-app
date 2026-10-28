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
};

export class ImportConflictError extends Error {
  constructor(detail = "Data posisi tidak cukup untuk digabung dengan riwayat yang sudah tersimpan.") {
    super(`${detail} Tidak ada data batch ini yang diubah. Gunakan laporan Deals lengkap yang mencakup pembukaan dan seluruh penutupan posisi, atau tinjau data lama terlebih dahulu.`);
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

/** Build a complete plan before writing anything. Conflicts reject the batch. */
export function planTradeImport(trades: ExtractedTrade[], source: TradeSource, include: string[], existing: Trade[]): ImportPlan {
  const selected = new Set(include);
  // The UI assigns occurrences before slicing into save batches. Do not reset
  // those identities at a batch boundary.
  const fallback = withImportOccurrences(trades);
  const prepared = trades.map((t, i) => t.ticket || t.occurrence != null ? t : fallback[i]);
  const byFingerprint = new Map<string, { row: ImportRow; trade: ExtractedTrade; observations: { row: ImportRow; trade: ExtractedTrade }[] }>();
  for (const trade of prepared) {
    const row = toTradeRows([trade], source).rows[0];
    if (!row?.import_fingerprint || !selected.has(row.import_fingerprint)) continue;
    const prev = byFingerprint.get(row.import_fingerprint);
    const observations = [...(prev?.observations ?? []), { row, trade }];
    const prefer = !prev || row.quantity > prev.row.quantity ||
      (row.quantity === prev.row.quantity && prev.trade.stop_loss == null && trade.stop_loss != null);
    byFingerprint.set(row.import_fingerprint, prefer ? { row, trade, observations } : { ...prev, observations });
  }
  const plan: ImportPlan = { changes: [], removals: [], inserted: 0, updated: 0, duplicates: 0 };
  const claimed = new Set<string>();
  for (const [fingerprint, bucket] of byFingerprint) {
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
    const stable = existing.filter((saved) => {
      if (!saved.import_fingerprint || saved.source === "manual" || !samePosition(row, saved)) return false;
      const evidence = readEvidence(saved);
      if (saved.import_fingerprint === fingerprint) {
        if (ticketKind === "deal" && evidence && !evidence.components.some((c) =>
          `T:${c.ticket}` === fingerprint && sameEconomics(componentEconomics(c), economics(row)))) return false;
        if (!evidence && (!sameTime(saved.opened_at, row.opened_at!) || !near(saved.entry_price, row.entry_price))) {
          throw new ImportConflictError("Nomor lama bertabrakan dengan posisi lain; identitasnya perlu ditinjau.");
        }
        return true;
      }
      if (evidence) {
        // A closing-deal number can equal an unrelated position number. Only
        // resolve a screenshot's untyped ticket when its exact deal agrees.
        return ticketKind === "deal" && !incoming.length && evidence.aliases.includes(fingerprint) && evidence.components.some((c) =>
          `T:${c.ticket}` === fingerprint && sameEconomics(componentEconomics(c), economics(row)));
      }
      if (aliases.has(saved.import_fingerprint)) {
        const component = incoming.find((c) => `T:${c.ticket}` === saved.import_fingerprint);
        return component ? componentFitsLegacy(saved, component) : false;
      }
      // Old screenshots used minute-granularity fingerprints, or lacked a
      // ticket later supplied by a report. Only an exact economic match is safe.
      return false;
    });
    const geometric = stable.length || !fingerprint.startsWith("S|") ? [] : existing.filter((saved) =>
      saved.import_metadata == null && saved.import_fingerprint?.startsWith("S|") && samePosition(row, saved) &&
      sameEconomics(economics(row), economics(saved)));
    if (geometric.length > 1) throw new ImportConflictError("Beberapa trade tanpa tiket terlihat identik; tidak aman menggabungkannya otomatis.");
    const candidates = stable.length ? stable : geometric;
    if (!candidates.length && existing.some((saved) => saved.import_fingerprint === fingerprint)) {
      throw new ImportConflictError("Nomor tiket ini bertabrakan dengan identitas lain di riwayat akun.");
    }
    // An old closing-deal ticket may be the same trade under a different ID.
    // Without source evidence, neither merging nor inserting is safe.
    const unresolved = existing.some((saved) => {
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
          `T:${c.ticket}` === fingerprint && sameEconomics(componentEconomics(c), economics(row)));
      }
      const old = economics(saved), next = economics(row);
      return near(old.entry_price, next.entry_price) && (
        sameEconomics(old, next) ||
        (sameTime(old.closed_at, next.closed_at) && near(old.exit_price, next.exit_price) && near(old.quantity, next.quantity)) ||
        (sameTime(old.opened_at, next.opened_at) && Date.parse(old.closed_at) <= Date.parse(next.closed_at) && old.quantity <= next.quantity)
      );
    });
    if (unresolved) throw new ImportConflictError("Ada catatan versi lama yang mungkin mewakili posisi yang sama, tetapi nomor deal penghubungnya tidak tersedia.");
    if (candidates.some((r) => claimed.has(r.id))) throw new ImportConflictError("Satu catatan lama cocok dengan lebih dari satu transaksi baru.");
    candidates.forEach((r) => claimed.add(r.id));
    const primary = candidates.find((r) => r.import_fingerprint === fingerprint) ?? candidates[0] ?? null;
    const canonicalFingerprint = primary && readEvidence(primary) ? primary.import_fingerprint! : fingerprint;
    const all = new Map<string, Component>();
    let snapshot: Economics | null = null;
    const add = (c: Component) => {
      const previous = all.get(c.ticket);
      if (previous && !sameEconomics(componentEconomics(previous), componentEconomics(c))) throw new ImportConflictError("Nomor deal sama memiliki angka yang berbeda.");
      if (!previous) all.set(c.ticket, c);
    };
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
    const components = [...all.values()].sort((a, b) => a.ticket.localeCompare(b.ticket));
    const derived = derive(components, snapshot);
    const evidence: Evidence = { version: 1, components, snapshot: derived.snapshot, aliases: [...aliases].sort() };
    const oldTags = primary?.tags ?? [];
    const stale = primary && (row.quantity < primary.quantity - 1e-8 ||
      Date.parse(row.closed_at!) < Date.parse(primary.closed_at!));
    if (stale) {
      row = { ...row, stop_loss: primary.stop_loss, take_profit: primary.take_profit,
        tags: primary.tags, source: primary.source };
    }
    if (primary?.source === "broker_report" && row.source === "screenshot") {
      row = { ...row, source: "broker_report" };
      if (primary.stop_loss != null || oldTags.includes("sl-none")) {
        row = { ...row, stop_loss: primary.stop_loss, take_profit: primary.take_profit, tags: primary.tags };
      }
    }
    const slKnown = row.stop_loss != null || row.tags?.includes("sl-none") || row.tags?.includes("sl");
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
      ticket: primary && canonicalFingerprint !== fingerprint ? primary.ticket : row.ticket,
    };
    if (primary && candidates.length === 1 && primary.import_fingerprint === canonicalFingerprint && sameEconomics(economics(primary), derived.value) &&
      stableJson(primary.import_metadata) === stableJson(merged.import_metadata) &&
      JSON.stringify(primary.tags) === JSON.stringify(tags) && primary.stop_loss === merged.stop_loss && primary.take_profit === merged.take_profit) {
      plan.duplicates++;
      continue;
    }
    plan.changes.push({ id: primary?.id ?? null, expected_updated_at: primary?.updated_at ?? null, row: merged });
    for (const saved of candidates) if (saved.id !== primary?.id) plan.removals.push({ id: saved.id, expected_updated_at: saved.updated_at });
    if (primary) plan.updated++; else plan.inserted++;
  }
  return plan;
}
