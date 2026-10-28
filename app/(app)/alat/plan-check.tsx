"use client";

import { CircleHelp, OctagonX, ShieldCheck, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { INSTRUMENTS } from "@/lib/analytics/lot-size";
import { checkPlan, type Verdict } from "@/lib/analytics/plan-check";
import { formatMoney, parseAmount } from "@/lib/format";
import type { AccountCurrency } from "@/lib/types/trade";

export type PlanContext = {
  currency: AccountCurrency;
  balance: number | null;
  riskPct: number;
  maxDailyLoss: number | null;
  maxTradesPerDay: number | null;
  todayPnl: number | null;
  todayTrades: number | null;
  clockKnown: boolean;
  nowMs: number;
  lastClosed: { pnl: number; closedAtMs: number; quantity: number } | null;
  overlotThreshold: number | null;
};

const VERDICT = {
  ok: { icon: ShieldCheck, text: "Sesuai aturanmu", style: "border-profit/40 bg-profit/10 text-profit" },
  warn: { icon: TriangleAlert, text: "Hati-hati: ada yang perlu disesuaikan", style: "border-warn/40 bg-warn/10 text-warn" },
  unknown: { icon: CircleHelp, text: "Belum bisa dinilai: lengkapi datanya dulu", style: "border-accent/40 bg-accent/10 text-accent" },
  stop: { icon: OctagonX, text: "Jangan entry dulu", style: "border-loss/40 bg-loss/10 text-loss" },
} as const;

const DOT: Record<Verdict, string> = { ok: "bg-profit", warn: "bg-warn", unknown: "bg-accent", stop: "bg-loss" };

/** Checks a planned entry from three angles before the trader presses buy or sell. */
export function PlanCheck({ context }: { context: PlanContext }) {
  const rupiah = context.currency === "IDR";
  const [form, setForm] = useState(() => initialForm(context));
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });

  const instrument = INSTRUMENTS.find((i) => i.symbol === form.symbol)!;
  const isCross = !form.symbol.startsWith("USD") && !form.symbol.endsWith("USD");
  const entry = parseAmount(form.entry);
  const lot = parseAmount(form.lot);
  const ready = entry > 0 && lot > 0;
  // Only time differences matter, so "now" is a fixed reference point.
  const now = 0;
  const minutes = parseAmount(form.minutesSince);
  const lastLot = parseAmount(form.lastLot);
  const lossDetailsKnown = Number.isFinite(minutes) && minutes >= 0 && Number.isFinite(lastLot) && lastLot > 0;
  const recentLossKnown = form.lastOutcome === "other" || (form.lastOutcome === "loss" && lossDetailsKnown);
  const todayPnl = parseAmount(form.todayPnl, { thousandsDot: rupiah });

  const result = ready
    ? checkPlan(
        {
          instrument,
          direction: form.direction,
          entry,
          stopLoss: parseAmount(form.stopLoss) > 0 ? parseAmount(form.stopLoss) : null,
          lot,
          balance: context.balance,
          riskPct: context.riskPct,
          usdToQuote: parseAmount(form.usdToQuote) || undefined,
          accountPerUsd: rupiah ? parseAmount(form.usdIdr, { thousandsDot: true }) : undefined,
          maxDailyLoss: context.maxDailyLoss,
          maxTradesPerDay: context.maxTradesPerDay,
          todayPnl: Number.isFinite(todayPnl) ? todayPnl : null,
          todayTrades: form.todayTrades.trim() ? Number(form.todayTrades) : null,
          recentLossKnown,
          lastClosed:
            form.lastOutcome === "loss" && lossDetailsKnown
              ? { pnl: -1, closedAtMs: now - minutes * 60_000, quantity: lastLot }
              : null,
          lastSameSideEntryMs: form.stackedRecently ? now : null,
          overlotThreshold: context.overlotThreshold,
          nowMs: now,
        },
        (v) => formatMoney(v, context.currency),
      )
    : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Instrumen">
          <select value={form.symbol} onChange={(e) => set({ symbol: e.target.value })} className="input">
            {INSTRUMENTS.map((i) => (
              <option key={i.symbol} value={i.symbol}>
                {i.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Arah">
          <div className="grid grid-cols-2 gap-2">
            {(["long", "short"] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => set({ direction: d })}
                className={`rounded-lg border px-3 py-2 text-sm ${form.direction === d ? (d === "long" ? "border-profit bg-profit/10 text-profit" : "border-loss bg-loss/10 text-loss") : "border-border text-muted"}`}
              >
                {d === "long" ? "Buy" : "Sell"}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Harga entry">
          <Input value={form.entry} onChange={(v) => set({ entry: v })} placeholder="2650.00" />
        </Field>
        <Field label="Stop loss">
          <Input value={form.stopLoss} onChange={(v) => set({ stopLoss: v })} placeholder="2645.00" />
        </Field>
        <Field label="Lot">
          <Input value={form.lot} onChange={(v) => set({ lot: v })} placeholder="0.01" />
        </Field>
        {isCross && (
          <Field label={`Kurs USD/${form.symbol.slice(3)}`}>
            <Input value={form.usdToQuote} onChange={(v) => set({ usdToQuote: v })} placeholder="150.00" />
          </Field>
        )}
        {rupiah && (
          <Field label="Kurs USD/IDR">
            <Input value={form.usdIdr} onChange={(v) => set({ usdIdr: v })} placeholder="16300" />
          </Field>
        )}
      </div>

      <details className="rounded-lg border border-border px-3 py-2 text-sm" open>
        <summary className="cursor-pointer text-muted">Kondisimu sekarang (diisi dari data impor, koreksi kalau perlu)</summary>
        {!context.clockKnown && <p className="mt-2 text-xs text-warn">Jam server broker belum diatur. Angka hari ini dan jeda sejak rugi belum bisa diisi otomatis; isi manual di bawah atau atur jam broker di Pengaturan.</p>}
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Hasil trade terakhir saat ini">
            <select value={form.lastOutcome} onChange={(e) => set({ lastOutcome: e.target.value as typeof form.lastOutcome })} className="input">
              <option value="unknown">Belum dikonfirmasi</option>
              <option value="loss">Trade terakhir rugi</option>
              <option value="other">Tidak rugi / belum ada trade</option>
            </select>
          </Field>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.stackedRecently} onChange={(e) => set({ stackedRecently: e.target.checked })} className="size-4" />
            Ada entry searah di simbol ini ≤5 menit lalu
          </label>
          {form.lastOutcome === "loss" && (
            <>
              <Field label="Menit sejak trade rugi itu ditutup">
                <Input value={form.minutesSince} onChange={(v) => set({ minutesSince: v })} placeholder="10" />
              </Field>
              <Field label="Lot trade rugi itu">
                <Input value={form.lastLot} onChange={(v) => set({ lastLot: v })} placeholder="0.01" />
              </Field>
            </>
          )}
          <Field label={`P&L hari ini (${context.currency})`}>
            <Input value={form.todayPnl} onChange={(v) => set({ todayPnl: v })} placeholder="0" />
          </Field>
          <Field label="Jumlah trade hari ini">
            <Input value={form.todayTrades} onChange={(v) => set({ todayTrades: v })} placeholder="0" />
          </Field>
        </div>
      </details>

      {!result ? (
        <p className="rounded-xl border border-border bg-background p-4 text-sm text-muted">Isi harga entry dan lot untuk mengecek rencanamu.</p>
      ) : (
        <div className="flex flex-col gap-3" aria-live="polite">
          <Banner verdict={result.verdict} />
          <ul className="grid gap-2 md:grid-cols-3">
            {result.perspectives.map((p) => (
              <li key={p.name} className="rounded-xl border border-border bg-background p-3 text-sm">
                <p className="flex items-center gap-2 font-medium">
                  <span className={`size-2 rounded-full ${DOT[p.verdict]}`} />
                  {p.name}
                </p>
                <ul className="mt-2 flex list-disc flex-col gap-1 pl-4 text-muted">
                  {p.points.map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-muted">Hanya mengecek risiko dan disiplin terhadap aturanmu sendiri, bukan arah market.</p>
    </div>
  );
}


/** Form values, prefilled from the imported trades. */
function initialForm(context: PlanContext) {
  // The server supplies a real instant using the configured broker offset.
  const minutesSinceLast = context.clockKnown && context.lastClosed ? Math.round((context.nowMs - context.lastClosed.closedAtMs) / 60_000) : null;
  return {
    symbol: "XAUUSD",
    direction: "long" as "long" | "short",
    entry: "",
    stopLoss: "",
    lot: "",
    usdToQuote: "",
    usdIdr: "",
    lastOutcome: (context.clockKnown ? (context.lastClosed && context.lastClosed.pnl < 0 ? "loss" : "other") : "unknown") as "loss" | "other" | "unknown",
    minutesSince: minutesSinceLast != null && minutesSinceLast >= 0 ? String(minutesSinceLast) : "",
    lastLot: context.lastClosed ? String(context.lastClosed.quantity) : "",
    stackedRecently: false,
    todayPnl: context.todayPnl == null ? "" : String(context.todayPnl),
    todayTrades: context.todayTrades == null ? "" : String(context.todayTrades),
  };
}

function Banner({ verdict }: { verdict: Verdict }) {
  const v = VERDICT[verdict];
  const Icon = v.icon;
  return (
    <p className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium ${v.style}`}>
      <Icon className="size-4" /> {v.text}
    </p>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs text-muted">{label}</span>
      {children}
    </label>
  );
}

function Input({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return <input inputMode="decimal" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} className="input num" />;
}
