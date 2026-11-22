// Trade sizes are not comparable across markets. Forex, gold, indices, crypto
// and bond CFDs are sized in MT5 lots (0.01, 0.10, 1.00), stocks in shares or
// stock lots (10, 100). Rules that compare sizes (revenge, overlot) only
// compare trades of the same unit.

export type LotUnit = "lots" | "shares";

export function lotUnit(market: string | null | undefined): LotUnit {
  return market === "stocks" ? "shares" : "lots";
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Size from which a trade counts as overlot: twice the trader's usual
 * (median) size, worked out separately for lots and for shares, each from at
 * least 10 trades. Null when neither has enough trades.
 */
export type OverlotRule = Partial<Record<LotUnit, number>> | null;

export function overlotThreshold(trades: { quantity: number; market?: string | null }[]): OverlotRule {
  const rule: Partial<Record<LotUnit, number>> = {};
  for (const unit of ["lots", "shares"] as const) {
    const sizes = trades.filter((t) => lotUnit(t.market) === unit).map((t) => t.quantity);
    if (sizes.length < 10) continue;
    const usual = median(sizes);
    if (usual > 0) rule[unit] = usual * 2;
  }
  return Object.keys(rule).length ? rule : null;
}

export function isOverlot(rule: OverlotRule, t: { quantity: number; market?: string | null }): boolean {
  const limit = rule?.[lotUnit(t.market)];
  return limit != null && t.quantity >= limit - 1e-9;
}
