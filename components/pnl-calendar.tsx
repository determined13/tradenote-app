"use client";

import { ChevronLeft, ChevronRight, X } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { EmotionBadge } from "@/components/emotion-badge";
import type { CalendarDay } from "@/lib/analytics/calendar";
import { formatCompactSigned, formatMoney, formatNumber, formatTime, pnlColor } from "@/lib/format";
import type { AccountCurrency } from "@/lib/types/trade";

const WEEKDAYS = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"];
const longDay = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Shift a "YYYY-MM" month by `delta` months. */
function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

const dateOf = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

export function PnlCalendar({
  month,
  days,
  today,
  currency,
  accountId,
}: {
  accountId: string;
  /** "YYYY-MM" */
  month: string;
  /** Days of this month that have closed trades, keyed "YYYY-MM-DD". */
  days: Record<string, CalendarDay>;
  /** "YYYY-MM-DD" in WIB */
  today: string;
  currency: AccountCurrency;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const leadingBlanks = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
  const title = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, 1)),
  );

  const inMonth = Object.values(days);
  const maxAbs = Math.max(1, ...inMonth.map((d) => Math.abs(d.pnl)));
  const total = inMonth.reduce((s, d) => s + d.pnl, 0);
  const green = inMonth.filter((d) => d.pnl > 0).length;
  const red = inMonth.filter((d) => d.pnl < 0).length;
  const detail = selected ? days[selected] : undefined;

  function pick(key: string) {
    const next = selected === key ? null : key;
    setSelected(next);
    if (!next) return;
    // On phones the detail sits below the grid; bring it into view.
    requestAnimationFrame(() => {
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      panel.current?.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Link href={`/?bulan=${shiftMonth(month, -1)}&akun=${accountId}`} className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-foreground" aria-label="Bulan sebelumnya">
            <ChevronLeft className="size-4" />
          </Link>
          <h3 className="min-w-36 text-center font-semibold capitalize">{title}</h3>
          <Link href={`/?bulan=${shiftMonth(month, 1)}&akun=${accountId}`} className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-foreground" aria-label="Bulan berikutnya">
            <ChevronRight className="size-4" />
          </Link>
        </div>
        <p className="text-sm text-muted">
          <span className="text-profit">{green} hari hijau</span> · <span className="text-loss">{red} hari merah</span> ·{" "}
          <span className={`num ${total > 0 ? "text-profit" : total < 0 ? "text-loss" : ""}`}>
            {formatMoney(total, currency, { sign: true })}
          </span>
        </p>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-muted sm:gap-1.5">
        {WEEKDAYS.map((d) => (
          <div key={d} className="pb-1">
            {d}
          </div>
        ))}
        {Array.from({ length: leadingBlanks }, (_, i) => (
          <div key={`blank-${i}`} />
        ))}
        {Array.from({ length: daysInMonth }, (_, i) => {
          const key = `${month}-${String(i + 1).padStart(2, "0")}`;
          const day = days[key];
          const cell = `flex aspect-square flex-col justify-between rounded-md border p-1 text-left sm:aspect-[5/4] sm:p-1.5 ${key === today ? "border-accent" : "border-border/60"}`;
          if (!day) {
            return (
              <div key={key} className={`${cell} bg-surface-2/40`}>
                <span className="text-[10px] sm:text-xs">{i + 1}</span>
              </div>
            );
          }
          const strength = 0.18 + 0.62 * (Math.abs(day.pnl) / maxAbs);
          const tone = day.pnl > 0 ? "var(--profit)" : day.pnl < 0 ? "var(--loss)" : "var(--muted)";
          const active = selected === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => pick(key)}
              aria-pressed={active}
              aria-label={`${i + 1} ${title}: ${formatMoney(day.pnl, currency, { sign: true })} dari ${day.trades} trade`}
              style={{ background: `color-mix(in srgb, ${tone} ${Math.round(strength * 100)}%, transparent)` }}
              className={`${cell} cursor-pointer text-foreground transition hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${active ? "ring-2 ring-foreground/80" : ""}`}
            >
              <span className="text-[10px] sm:text-xs">{i + 1}</span>
              <span className="num hidden truncate text-[10px] font-medium sm:block sm:text-xs">{formatCompactSigned(day.pnl, currency)}</span>
            </button>
          );
        })}
      </div>

      <div ref={panel} aria-live="polite" className="scroll-mt-4">
        {selected && detail ? (
          <DayDetail dayKey={selected} day={detail} currency={currency} accountId={accountId} onClose={() => setSelected(null)} />
        ) : (
          inMonth.length > 0 && <p className="text-xs text-muted">Ketuk tanggal berwarna untuk melihat P&amp;L dan trade hari itu.</p>
        )}
      </div>
    </div>
  );
}

function DayDetail({
  dayKey,
  day,
  currency,
  accountId,
  onClose,
}: {
  dayKey: string;
  day: CalendarDay;
  currency: AccountCurrency;
  accountId: string;
  onClose: () => void;
}) {
  const flags = [
    { count: day.stopOuts, label: "stop-out", tone: "border-loss/40 bg-loss/10 text-loss" },
    { count: day.revenge, label: "revenge", tone: "border-loss/40 bg-loss/10 text-loss" },
    { count: day.layering, label: "layering", tone: "border-warn/40 bg-warn/10 text-warn" },
  ].filter((f) => f.count > 0);
  const flat = day.trades - day.wins - day.losses;

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface-2/40 p-4">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-sm text-muted capitalize">{longDay.format(dateOf(dayKey))}</h4>
          <p className={`num text-xl font-semibold ${pnlColor(day.pnl)}`}>{formatMoney(day.pnl, currency, { sign: true })}</p>
          <p className="text-xs text-muted">
            {day.trades} trade · {day.wins} menang · {day.losses} kalah{flat ? ` · ${flat} impas` : ""}
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Tutup detail hari" className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-foreground">
          <X className="size-4" />
        </button>
      </header>

      {flags.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {flags.map((f) => (
            <li key={f.label} className={`rounded-md border px-2 py-0.5 text-xs font-medium ${f.tone}`}>
              {f.count} {f.label}
            </li>
          ))}
        </ul>
      )}

      <ul className="divide-y divide-border/60">
        {day.shown.map((t) => (
          <li key={t.id} className="flex items-center gap-3 py-2 text-sm">
            <span className="num w-11 shrink-0 text-xs text-muted">{formatTime(t.openedAt)}</span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="truncate">
                <span className="font-medium">{t.symbol}</span>{" "}
                <span className={t.direction === "long" ? "text-profit" : "text-loss"}>{t.direction === "long" ? "Buy" : "Sell"}</span>
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="num text-xs text-muted">{formatNumber(t.quantity)} lot</span>
                {t.emotion !== "TENANG" && <EmotionBadge emotion={t.emotion} />}
                {t.stopOut && (
                  <span className="rounded-md border border-loss/40 bg-loss/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-loss">STOP-OUT</span>
                )}
              </div>
            </div>
            <span className={`num shrink-0 font-medium ${pnlColor(t.pnl)}`}>{formatMoney(t.pnl, currency, { sign: true })}</span>
          </li>
        ))}
      </ul>

      <footer className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span>
          {day.trades > day.shown.length ? `${day.shown.length} dari ${day.trades} trade dengan hasil terbesar. ` : ""}Jam buka mengikuti jam MT5.
        </span>
        <Link href={`/trades?akun=${accountId}&tanggal=${dayKey}`} className="font-medium text-accent hover:underline">
          {day.trades > day.shown.length ? `Lihat semua ${day.trades} trade` : "Buka di halaman Trades"}
        </Link>
      </footer>
    </section>
  );
}
