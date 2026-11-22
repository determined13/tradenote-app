// Database types for supabase-js, matching supabase/migrations.
// Written by hand in the same shape as `supabase gen types typescript`.
// If you regenerate this file, the text columns below with fixed values
// (market, direction, status) will come back as plain `string`.

export type TradeMarket =
  | "forex"
  | "crypto"
  | "stocks"
  | "indices"
  | "commodities"
  | "futures"
  | "options"
  | "bonds"
  | "other";
export type TradeDirection = "long" | "short";
export type TradeStatus = "open" | "closed" | "cancelled";
export type TradeSource = "manual" | "screenshot" | "broker_report";
export type AccountCurrency = "USD" | "USC" | "IDR";
export type LicenseStatus = "active" | "revoked";

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      trades: {
        Row: {
          id: string;
          user_id: string;
          symbol: string;
          market: TradeMarket;
          direction: TradeDirection;
          status: TradeStatus;
          entry_price: number;
          exit_price: number | null;
          quantity: number;
          stop_loss: number | null;
          take_profit: number | null;
          fees: number;
          pnl: number | null;
          /** Computed by the database from entry, exit and stop loss. */
          r_multiple: number | null;
          opened_at: string;
          closed_at: string | null;
          setup: string | null;
          timeframe: string | null;
          tags: string[];
          notes: string | null;
          screenshot_urls: string[];
          source: TradeSource;
          ticket: string | null;
          swap: number;
          import_fingerprint: string | null;
          /** Import reconciliation evidence; absent on records from older releases. */
          import_metadata?: Json | null;
          account_id: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          /** Defaults to the signed-in user. */
          user_id?: string;
          symbol: string;
          market?: TradeMarket;
          direction: TradeDirection;
          status?: TradeStatus;
          entry_price: number;
          exit_price?: number | null;
          quantity: number;
          stop_loss?: number | null;
          take_profit?: number | null;
          fees?: number;
          pnl?: number | null;
          r_multiple?: never;
          opened_at?: string;
          closed_at?: string | null;
          setup?: string | null;
          timeframe?: string | null;
          tags?: string[];
          notes?: string | null;
          screenshot_urls?: string[];
          source?: TradeSource;
          ticket?: string | null;
          swap?: number;
          import_fingerprint?: string | null;
          import_metadata?: Json | null;
          /** The trading account this trade belongs to. */
          account_id: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          symbol?: string;
          market?: TradeMarket;
          direction?: TradeDirection;
          status?: TradeStatus;
          entry_price?: number;
          exit_price?: number | null;
          quantity?: number;
          stop_loss?: number | null;
          take_profit?: number | null;
          fees?: number;
          pnl?: number | null;
          r_multiple?: never;
          opened_at?: string;
          closed_at?: string | null;
          setup?: string | null;
          timeframe?: string | null;
          tags?: string[];
          notes?: string | null;
          screenshot_urls?: string[];
          source?: TradeSource;
          ticket?: string | null;
          swap?: number;
          import_fingerprint?: string | null;
          import_metadata?: Json | null;
          account_id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      licenses: {
        Row: {
          id: string;
          email: string;
          license_key: string;
          status: LicenseStatus;
          user_id: string | null;
          source: string;
          order_id: string | null;
          product: string | null;
          raw_payload: Json | null;
          created_at: string;
          activated_at: string | null;
          last_login_at: string | null;
          key_emailed_at: string | null;
        };
        Insert: {
          id?: string;
          email: string;
          license_key: string;
          status?: LicenseStatus;
          user_id?: string | null;
          source?: string;
          order_id?: string | null;
          product?: string | null;
          raw_payload?: Json | null;
          created_at?: string;
          activated_at?: string | null;
          last_login_at?: string | null;
          key_emailed_at?: string | null;
        };
        Update: {
          id?: string;
          email?: string;
          license_key?: string;
          status?: LicenseStatus;
          user_id?: string | null;
          source?: string;
          order_id?: string | null;
          product?: string | null;
          raw_payload?: Json | null;
          created_at?: string;
          activated_at?: string | null;
          last_login_at?: string | null;
          key_emailed_at?: string | null;
        };
        Relationships: [];
      };
      payment_events: {
        Row: {
          id: string;
          source: string;
          event_id: string;
          event_name: string;
          order_id: string | null;
          payload: Json;
          received_at: string;
          processed_at: string | null;
          result: string | null;
        };
        Insert: {
          id?: string;
          source: string;
          event_id: string;
          event_name: string;
          order_id?: string | null;
          payload: Json;
          received_at?: string;
          processed_at?: string | null;
          result?: string | null;
        };
        Update: {
          id?: string;
          source?: string;
          event_id?: string;
          event_name?: string;
          order_id?: string | null;
          payload?: Json;
          received_at?: string;
          processed_at?: string | null;
          result?: string | null;
        };
        Relationships: [];
      };
      trading_accounts: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          broker: string | null;
          account_number: string | null;
          currency: AccountCurrency;
          starting_balance: number | null;
          max_daily_loss: number | null;
          created_at: string;
          broker_utc_offset_minutes?: number | null;
          trade_revision?: number;
        };
        Insert: {
          id?: string;
          user_id?: string;
          name: string;
          broker?: string | null;
          account_number?: string | null;
          currency?: AccountCurrency;
          starting_balance?: number | null;
          max_daily_loss?: number | null;
          created_at?: string;
          broker_utc_offset_minutes?: number | null;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          broker?: string | null;
          account_number?: string | null;
          currency?: AccountCurrency;
          starting_balance?: number | null;
          max_daily_loss?: number | null;
          created_at?: string;
          broker_utc_offset_minutes?: number | null;
        };
        Relationships: [];
      };
      trader_settings: {
        Row: {
          user_id: string;
          account_currency: AccountCurrency;
          starting_balance: number | null;
          risk_per_trade_pct: number;
          max_daily_loss: number | null;
          max_trades_per_day: number | null;
          checklist: string[];
          updated_at: string;
        };
        Insert: {
          user_id?: string;
          account_currency?: AccountCurrency;
          starting_balance?: number | null;
          risk_per_trade_pct?: number;
          max_daily_loss?: number | null;
          max_trades_per_day?: number | null;
          checklist?: string[];
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          account_currency?: AccountCurrency;
          starting_balance?: number | null;
          risk_per_trade_pct?: number;
          max_daily_loss?: number | null;
          max_trades_per_day?: number | null;
          checklist?: string[];
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
      has_active_license: { Args: never; Returns: boolean };
      owns_trading_account: { Args: { account: string }; Returns: boolean };
      apply_trade_import: {
        Args: { account: string; expected_revision: number; changes: Json; removals: Json };
        Returns: Json;
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};

type PublicTables = Database["public"]["Tables"];

export type Tables<T extends keyof PublicTables> = PublicTables[T]["Row"];
export type TablesInsert<T extends keyof PublicTables> = PublicTables[T]["Insert"];
export type TablesUpdate<T extends keyof PublicTables> = PublicTables[T]["Update"];
