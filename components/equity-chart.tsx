import type { EquityPoint } from "@/lib/analytics/stats";
import { formatDateTime, formatMoney } from "@/lib/format";
import type { AccountCurrency } from "@/lib/types/trade";

const W = 800;
const H = 220;
const PAD = 8;

/** Equity line with a zero/start baseline. Server-rendered SVG, no chart library. */
export function EquityChart({
  points,
  start,
  currency,
}: {
  points: EquityPoint[];
  start: number;
  currency: AccountCurrency;
}) {
  if (points.length < 2) {
    return <p className="py-16 text-center text-sm text-muted">Equity curve muncul setelah ada minimal 2 trade tertutup.</p>;
  }

  const values = [start, ...points.map((p) => p.equity)];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const x = (i: number) => PAD + (i / points.length) * (W - PAD * 2);
  const y = (v: number) => PAD + (1 - (v - min) / span) * (H - PAD * 2);

  const coords = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  const line = `M${coords.join(" L")}`;
  const area = `${line} L${x(points.length).toFixed(1)},${H - PAD} L${x(0).toFixed(1)},${H - PAD} Z`;
  const last = points.at(-1)!;
  const up = last.equity >= start;
  const color = up ? "var(--profit)" : "var(--loss)";

  return (
    <figure className="flex flex-col gap-2">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-56 w-full"
        role="img"
        aria-label={`Equity dari ${formatMoney(start, currency)} ke ${formatMoney(last.equity, currency)} dalam ${points.length} trade`}
      >
        <defs>
          <linearGradient id="equity-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.25" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        <line
          x1={PAD}
          x2={W - PAD}
          y1={y(start)}
          y2={y(start)}
          stroke="var(--border)"
          strokeDasharray="4 4"
          vectorEffect="non-scaling-stroke"
        />
        <path d={area} fill="url(#equity-fill)" />
        <path d={line} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <figcaption className="flex flex-wrap justify-between gap-2 text-xs text-muted">
        <span>
          Tertinggi <span className="num text-foreground">{formatMoney(max, currency)}</span> · Terendah{" "}
          <span className="num text-foreground">{formatMoney(min, currency)}</span>
        </span>
        <span>
          Terakhir {formatDateTime(last.time)} ·{" "}
          <span className={`num ${up ? "text-profit" : "text-loss"}`}>{formatMoney(last.equity, currency)}</span>
        </span>
      </figcaption>
    </figure>
  );
}
