"use client";

import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { calculateLot, INSTRUMENTS } from "@/lib/analytics/lot-size";
import { formatMoney, formatNumber, parseAmount } from "@/lib/format";
import type { AccountCurrency } from "@/lib/types/trade";

export function LotCalculator({
  defaultBalance,
  defaultRiskPct,
  currency,
}: {
  defaultBalance: number | null;
  defaultRiskPct: number;
  currency: AccountCurrency;
}) {
  const [symbol, setSymbol] = useState("XAUUSD");
  const [balance, setBalance] = useState(defaultBalance ? String(defaultBalance) : "");
  const [riskPct, setRiskPct] = useState(String(defaultRiskPct));
  const [entry, setEntry] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [usdToQuote, setUsdToQuote] = useState("");
  const [usdIdr, setUsdIdr] = useState("");

  const instrument = INSTRUMENTS.find((i) => i.symbol === symbol)!;
  const isCross = !symbol.startsWith("USD") && !symbol.endsWith("USD");
  const touched = entry !== "" && stopLoss !== "";
  const rupiah = currency === "IDR";
  const result = calculateLot({
    instrument,
    balance: parseAmount(balance, { thousandsDot: rupiah }),
    riskPct: parseAmount(riskPct),
    entry: parseAmount(entry),
    stopLoss: parseAmount(stopLoss),
    usdToQuote: parseAmount(usdToQuote) || undefined,
    // Rupiah accounts: dollar losses are converted with the rate the trader enters.
    accountPerUsd: rupiah ? parseAmount(usdIdr, { thousandsDot: true }) : undefined,
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Instrumen">
          <select value={symbol} onChange={(e) => setSymbol(e.target.value)} className="input">
            {INSTRUMENTS.map((i) => (
              <option key={i.symbol} value={i.symbol}>
                {i.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={`Saldo akun (${currency})`}>
          <NumberInput value={balance} onChange={setBalance} placeholder={currency === "IDR" ? "15000000" : "1000"} />
        </Field>
        {currency === "IDR" && (
          <Field label="Kurs USD/IDR saat ini">
            <NumberInput value={usdIdr} onChange={setUsdIdr} placeholder="16300" />
          </Field>
        )}
        <Field label="Risiko per trade (%)">
          <NumberInput value={riskPct} onChange={setRiskPct} placeholder="1" />
        </Field>
        {isCross && (
          <Field label={`Kurs USD/${symbol.slice(3)} saat ini`}>
            <NumberInput value={usdToQuote} onChange={setUsdToQuote} placeholder={symbol.endsWith("JPY") ? "150.00" : "1.0000"} />
          </Field>
        )}
        <Field label="Harga entry">
          <NumberInput value={entry} onChange={setEntry} placeholder={symbol === "XAUUSD" ? "2650.00" : "1.08500"} />
        </Field>
        <Field label="Harga stop loss">
          <NumberInput value={stopLoss} onChange={setStopLoss} placeholder={symbol === "XAUUSD" ? "2645.00" : "1.08250"} />
        </Field>
      </div>

      <div className="rounded-xl border border-border bg-background p-4" aria-live="polite">
        {!touched ? (
          <p className="text-sm text-muted">Isi harga entry dan stop loss untuk melihat ukuran lot.</p>
        ) : !result.ok ? (
          <p className="text-sm text-warn">{result.error}</p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex items-baseline gap-2">
              <span className="num text-4xl font-semibold text-profit">{formatNumber(result.lot)}</span>
              <span className="text-muted">lot</span>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
              <Stat label="Risiko rencana" value={formatMoney(result.riskAmount, currency)} />
              <Stat label="Risiko dengan lot ini" value={formatMoney(result.actualRisk, currency)} />
              <Stat label="Jarak SL" value={`${formatNumber(result.stopPips, 1)} pip`} />
              <Stat label="Rugi per 1 lot" value={formatMoney(result.lossPerLot, currency)} />
            </dl>
            {result.aboveRisk && (
              <p className="flex items-start gap-2 text-sm text-warn">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                Lot minimum (0.01) sudah melebihi risiko yang kamu tetapkan. Perlebar saldo, kecilkan jarak SL, atau lewati
                trade ini.
              </p>
            )}
          </div>
        )}
      </div>
      {currency === "USC" && (
        <p className="text-xs text-muted">Akun cent: saldo dalam USC dan hasil dalam lot cent (aturan umum broker seperti Exness).</p>
      )}
    </div>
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

function NumberInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <input
      inputMode="decimal"
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className="input num"
    />
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="num">{value}</dd>
    </div>
  );
}
