import type {
  AccountCurrency,
  Tables,
  TablesInsert,
  TablesUpdate,
  TradeDirection,
  TradeMarket,
  TradeSource,
  TradeStatus,
} from "./database";

export type { AccountCurrency, TradeDirection, TradeMarket, TradeSource, TradeStatus };

/** A trade as read from the database. */
export type Trade = Tables<"trades">;
/** Fields for creating a trade. */
export type NewTrade = TablesInsert<"trades">;
/** Fields for editing a trade. */
export type TradeChanges = TablesUpdate<"trades">;
/** Risk rules and account details for one user. */
export type TraderSettings = Tables<"trader_settings">;

// Option lists for forms and filters. They must match the checks in the migrations.
export const TRADE_MARKETS = [
  "forex",
  "crypto",
  "stocks",
  "indices",
  "commodities",
  "futures",
  "options",
  "bonds",
  "other",
] as const satisfies readonly TradeMarket[];

export const TRADE_DIRECTIONS = ["long", "short"] as const satisfies readonly TradeDirection[];

export const TRADE_STATUSES = ["open", "closed", "cancelled"] as const satisfies readonly TradeStatus[];

/** One MT5 account (its own journal, currency and balance). */
export type TradingAccount = Tables<"trading_accounts">;
