import type { AccountCurrency } from "@/lib/types/trade";

/** Calendar days and times are shown in WIB, matching how imports are stored. */
export const APP_TIME_ZONE = "Asia/Jakarta";

// USD and USC use "." for decimals, the same as MT5. Rupiah uses the
// Indonesian currency style without decimals: Rp 914.941 (a no-break space
// keeps "Rp" and the number on one line).
const amount = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rupiah = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", minimumFractionDigits: 0, maximumFractionDigits: 0 });
const rupiahCompact = new Intl.NumberFormat("id-ID", { notation: "compact", maximumFractionDigits: 1 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

const signOf = (value: number, sign: boolean) => (value < 0 ? "-" : sign && value > 0 ? "+" : "");

export function formatMoney(
  value: number | null | undefined,
  currency: AccountCurrency = "USD",
  { sign = false }: { sign?: boolean } = {},
) {
  if (value == null || Number.isNaN(value)) return "–";
  const prefix = signOf(value, sign);
  const abs = Math.abs(value);
  if (currency === "IDR") return `${prefix}${rupiah.format(abs)}`;
  if (currency === "USC") return `${prefix}${amount.format(abs)} USC`;
  return `${prefix}$${amount.format(abs)}`;
}

/** "+12.30" / "-4.10", in account currency without a symbol. */
export function formatSigned(value: number | null | undefined) {
  if (value == null || Number.isNaN(value)) return "–";
  return `${signOf(value, true)}${amount.format(Math.abs(value))}`;
}

/** Short signed amount for small spaces like calendar cells: "+915 rb", "+1,6 jt", "+12.30". */
export function formatCompactSigned(value: number | null | undefined, currency: AccountCurrency = "USD") {
  if (value == null || Number.isNaN(value)) return "–";
  const abs = Math.abs(value);
  if (currency === "IDR") return `${signOf(value, true)}${rupiahCompact.format(abs)}`;
  return `${signOf(value, true)}${abs >= 10_000 ? compact.format(abs) : amount.format(abs)}`;
}

/**
 * Reads a typed amount in either style: MT5 ("1 552 145.32", "2650.50") or
 * Indonesian ("15.000.000", "1.552.145,32", "0,5"). With `thousandsDot`, a
 * single dot followed by exactly three digits ("16.300") means thousands.
 * Returns NaN when the text is not a number.
 */
export function parseAmount(text: string, { thousandsDot = false }: { thousandsDot?: boolean } = {}): number {
  let s = text.trim().replace(/[\s ]/g, "").replace(/^Rp/i, "");
  if (!s) return NaN;
  const dots = (s.match(/\./g) ?? []).length;
  const commas = (s.match(/,/g) ?? []).length;
  if (dots && commas) {
    // Whichever comes last is the decimal separator.
    s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (commas) {
    s = commas > 1 || (thousandsDot && /^\d{1,3}(,\d{3})+$/.test(s)) ? s.replace(/,/g, "") : s.replace(",", ".");
  } else if (dots > 1 || (thousandsDot && /^\d{1,3}\.\d{3}$/.test(s))) {
    s = s.replace(/\./g, "");
  }
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

export function formatNumber(value: number | null | undefined, digits = 2) {
  if (value == null || Number.isNaN(value)) return "–";
  return value.toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function formatPercent(value: number | null | undefined, digits = 1) {
  if (value == null || Number.isNaN(value)) return "–";
  return `${(value * 100).toFixed(digits)}%`;
}

const dateTime = new Intl.DateTimeFormat("id-ID", {
  timeZone: APP_TIME_ZONE,
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDateTime(iso: string | null | undefined) {
  return iso ? dateTime.format(new Date(iso)) : "–";
}

const timeFormat = new Intl.DateTimeFormat("id-ID", { timeZone: APP_TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** "21:58" in WIB (for MT5 imports this shows the broker's server clock). */
export function formatTime(iso: string) {
  return timeFormat.format(new Date(iso)).replace(".", ":");
}

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: APP_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** "2026-10-25" for the WIB calendar day of a timestamp. */
export function dayKey(iso: string | Date) {
  return dayFormat.format(typeof iso === "string" ? new Date(iso) : iso);
}

const hourFormat = new Intl.DateTimeFormat("en-US", { timeZone: APP_TIME_ZONE, hour: "numeric", hourCycle: "h23" });

/** Hour 0–23 of a timestamp in WIB. */
export function hourOfDay(iso: string) {
  return Number(hourFormat.format(new Date(iso))) % 24;
}

export function pnlColor(value: number | null | undefined) {
  if (!value) return "text-muted";
  return value > 0 ? "text-profit" : "text-loss";
}
