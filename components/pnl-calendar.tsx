import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { formatCompactSigned, formatMoney } from "@/lib/format";
import type { AccountCurrency } from "@/lib/types/trade";

const WEEKDAYS = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"];

/** Shift a "YYYY-MM" month by `delta` months. */
export function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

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
  days: Map<string, { pnl: number; trades: number }>;
  /** "YYYY-MM-DD" in WIB */
  today: string;
  currency: AccountCurrency;
}) {
  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const leadingBlanks = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
  const title = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(y, m - 1, 1)),
  );

  const inMonth = [...days.entries()].filter(([key]) => key.startsWith(month));
  const maxAbs = Math.max(1, ...inMonth.map(([, d]) => Math.abs(d.pnl)));
  const total = inMonth.reduce((s, [, d]) => s + d.pnl, 0);
  const green = inMonth.filter(([, d]) => d.pnl > 0).length;
  const red = inMonth.filter(([, d]) => d.pnl < 0).length;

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
          const day = days.get(key);
          const strength = day ? 0.18 + 0.62 * (Math.abs(day.pnl) / maxAbs) : 0;
          const tone = day ? (day.pnl > 0 ? "var(--profit)" : day.pnl < 0 ? "var(--loss)" : "var(--muted)") : null;
          return (
            <div
              key={key}
              title={day ? `${key}: ${formatMoney(day.pnl, currency, { sign: true })} dari ${day.trades} trade` : key}
              style={tone ? { background: `color-mix(in srgb, ${tone} ${Math.round(strength * 100)}%, transparent)` } : undefined}
              className={`flex aspect-square flex-col justify-between rounded-md border p-1 text-left sm:aspect-[5/4] sm:p-1.5 ${key === today ? "border-accent" : "border-border/60"} ${day ? "text-foreground" : "bg-surface-2/40"}`}
            >
              <span className="text-[10px] sm:text-xs">{i + 1}</span>
              {day && (
                <span className="num hidden truncate text-[10px] font-medium sm:block sm:text-xs">{formatCompactSigned(day.pnl, currency)}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
