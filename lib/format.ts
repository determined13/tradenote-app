import type { AccountCurrency } from "@/lib/types/trade";

/** Calendar days and times are shown in WIB, matching how imports are stored. */
export const APP_TIME_ZONE = "Asia/Jakarta";

// Numbers use "." for decimals, the same as MT5.
const amount = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatMoney(
  value: number | null | undefined,
  currency: AccountCurrency = "USD",
  { sign = false }: { sign?: boolean } = {},
) {
  if (value == null || Number.isNaN(value)) return "–";
  const prefix = value < 0 ? "-" : sign && value > 0 ? "+" : "";
  const body = amount.format(Math.abs(value));
  return currency === "USC" ? `${prefix}${body} USC` : `${prefix}$${body}`;
}

/** "+12.30" / "-4.10", in account currency without a symbol. */
export function formatSigned(value: number | null | undefined) {
  if (value == null || Number.isNaN(value)) return "–";
  return `${value > 0 ? "+" : value < 0 ? "-" : ""}${amount.format(Math.abs(value))}`;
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

export function pnlColor(value: number | null | undefined) {
  if (!value) return "text-muted";
  return value > 0 ? "text-profit" : "text-loss";
}
