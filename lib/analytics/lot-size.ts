// Position size calculator for forex and gold.
//
// Works in account currency units. For cent accounts (USC) the same formula
// gives cent lots, because both the balance and the lot are 1/100 of a
// standard account on most brokers. For IDR accounts, pass the USD/IDR rate
// as accountPerUsd.

export type InstrumentPreset = {
  symbol: string;
  label: string;
  contractSize: number;
  /** Price change of one pip. */
  pipSize: number;
};

export const INSTRUMENTS: InstrumentPreset[] = [
  { symbol: "XAUUSD", label: "XAUUSD (Gold)", contractSize: 100, pipSize: 0.1 },
  { symbol: "XAGUSD", label: "XAGUSD (Silver)", contractSize: 5000, pipSize: 0.01 },
  { symbol: "EURUSD", label: "EURUSD", contractSize: 100_000, pipSize: 0.0001 },
  { symbol: "GBPUSD", label: "GBPUSD", contractSize: 100_000, pipSize: 0.0001 },
  { symbol: "AUDUSD", label: "AUDUSD", contractSize: 100_000, pipSize: 0.0001 },
  { symbol: "NZDUSD", label: "NZDUSD", contractSize: 100_000, pipSize: 0.0001 },
  { symbol: "USDJPY", label: "USDJPY", contractSize: 100_000, pipSize: 0.01 },
  { symbol: "USDCHF", label: "USDCHF", contractSize: 100_000, pipSize: 0.0001 },
  { symbol: "USDCAD", label: "USDCAD", contractSize: 100_000, pipSize: 0.0001 },
  { symbol: "GBPJPY", label: "GBPJPY", contractSize: 100_000, pipSize: 0.01 },
  { symbol: "EURJPY", label: "EURJPY", contractSize: 100_000, pipSize: 0.01 },
];

export type LotInput = {
  instrument: InstrumentPreset;
  balance: number;
  riskPct: number;
  entry: number;
  stopLoss: number;
  /**
   * Price of 1 USD in the quote currency, needed for pairs that do not
   * contain USD in the quote (for example USDJPY 150 for GBPJPY).
   * Ignored for XXXUSD and USDXXX pairs.
   */
  usdToQuote?: number;
  lotStep?: number;
  minLot?: number;
  /**
   * Account currency units per 1 USD, for accounts not in dollars
   * (for example 16300 for an IDR account). Defaults to 1 (USD or USC).
   */
  accountPerUsd?: number;
};

export type LotResult =
  | {
      ok: true;
      lot: number;
      riskAmount: number;
      /** Money lost at the stop loss with the rounded lot. */
      actualRisk: number;
      lossPerLot: number;
      stopDistance: number;
      stopPips: number;
      /** True when even the minimum lot risks more than planned. */
      aboveRisk: boolean;
    }
  | { ok: false; error: string };

/** How many account-currency units one quote-currency unit is worth. */
function quoteToAccount(input: LotInput): number | null {
  const s = input.instrument.symbol;
  if (s.endsWith("USD")) return 1;
  if (s.startsWith("USD")) return 1 / input.entry;
  return input.usdToQuote && input.usdToQuote > 0 ? 1 / input.usdToQuote : null;
}

export function calculateLot(input: LotInput): LotResult {
  const { instrument, balance, riskPct, entry, stopLoss } = input;
  const step = input.lotStep ?? 0.01;
  const minLot = input.minLot ?? 0.01;

  if (!(balance > 0)) return { ok: false, error: "Isi saldo akun." };
  if (!(riskPct > 0 && riskPct <= 100)) return { ok: false, error: "Risiko per trade harus antara 0 dan 100%." };
  if (!(entry > 0 && stopLoss > 0)) return { ok: false, error: "Isi harga entry dan stop loss." };
  const stopDistance = Math.abs(entry - stopLoss);
  if (stopDistance === 0) return { ok: false, error: "Stop loss tidak boleh sama dengan entry." };

  const quoteToUsd = quoteToAccount(input);
  if (quoteToUsd == null) return { ok: false, error: `Isi kurs USD/${instrument.symbol.slice(3)} untuk pair ini.` };
  const accountPerUsd = input.accountPerUsd ?? 1;
  if (!(accountPerUsd > 0)) return { ok: false, error: "Isi kurs USD ke mata uang akun." };
  const rate = quoteToUsd * accountPerUsd;

  const riskAmount = (balance * riskPct) / 100;
  const lossPerLot = stopDistance * instrument.contractSize * rate;
  const rawLot = riskAmount / lossPerLot;
  // Round down so the trade never risks more than planned (small epsilon for float error).
  const rounded = Math.floor(rawLot / step + 1e-9) * step;
  const lot = Math.max(minLot, Number(rounded.toFixed(2)));

  return {
    ok: true,
    lot,
    riskAmount: round2(riskAmount),
    actualRisk: round2(lot * lossPerLot),
    lossPerLot: round2(lossPerLot),
    stopDistance: Number(stopDistance.toFixed(5)),
    stopPips: Number((stopDistance / instrument.pipSize).toFixed(1)),
    aboveRisk: rounded < minLot,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
