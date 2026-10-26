// Decides which trading account an import belongs to. Pure functions.
//
// Reports usually print the account number and currency, so they map exactly.
// MT5 phone screenshots show neither, so the account is guessed from the
// symbols (brokers use different symbol names per account type) and the user
// confirms it in the preview.

import type { AccountCurrency } from "@/lib/types/trade";

export type AccountRef = {
  id: string;
  name: string;
  currency: AccountCurrency;
  account_number: string | null;
  broker?: string | null;
};

/** Same broker, ignoring case and spacing. Two different known brokers never match. */
export function sameBrokerName(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (x: string | null | undefined) => (x ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return norm(a) === norm(b);
}

/** What the report or screenshot says about its account. */
export type DetectedAccount = {
  number: string | null;
  currency: AccountCurrency | null;
  broker: string | null;
};

export type NewAccountDraft = {
  name: string;
  number: string | null;
  broker: string | null;
  currency: AccountCurrency;
};

export type AccountSuggestion =
  | { kind: "existing"; accountId: string; reason: string }
  | ({ kind: "new"; reason: string } & NewAccountDraft);

export function toAccountCurrency(value: string | null | undefined): AccountCurrency | null {
  const upper = value?.trim().toUpperCase();
  return upper === "USD" || upper === "USC" || upper === "IDR" ? upper : null;
}

/** Cent accounts often add a lowercase "c" to symbols: XAUUSDc, EURUSDc. */
export function currencyFromSymbols(symbols: string[]): AccountCurrency | null {
  if (!symbols.length) return null;
  const cent = symbols.filter((s) => /[A-Z]{3,}c$/.test(s.trim())).length;
  return cent / symbols.length >= 0.5 ? "USC" : null;
}

const CURRENCY_NAME: Record<AccountCurrency, string> = { USD: "USD", USC: "Cent (USC)", IDR: "Rupiah" };

export function suggestAccount(input: {
  accounts: AccountRef[];
  detected: DetectedAccount;
  /** Symbols in this import. */
  symbols: string[];
  /** Symbols already saved per account id. */
  symbolsByAccount: Map<string, Set<string>>;
  /** Account of the most recently saved trade. */
  lastUsedAccountId: string | null;
}): AccountSuggestion {
  const { accounts, detected, symbols, symbolsByAccount, lastUsedAccountId } = input;
  const currency = detected.currency ?? currencyFromSymbols(symbols);

  // 1. The report names the account. The same login at another broker is another account;
  //    an account saved without a broker still matches by number.
  if (detected.number) {
    const match = accounts.find(
      (a) =>
        a.account_number === detected.number &&
        (!a.broker || !detected.broker || sameBrokerName(a.broker, detected.broker)),
    );
    if (match) return { kind: "existing", accountId: match.id, reason: `Nomor akun ${detected.number} dari laporan` };
    return {
      kind: "new",
      name: `${detected.broker ?? "Akun"} ${detected.number}`.slice(0, 60),
      number: detected.number,
      broker: detected.broker,
      currency: currency ?? "USD",
      reason: `Akun baru dari laporan (A/C ${detected.number}${currency ? `, ${currency}` : ""})`,
    };
  }

  // Accounts that do not contradict a known currency.
  const fitting = accounts.filter((a) => !currency || a.currency === currency);

  // 2. The same symbols were traded in one account before.
  const unique = [...new Set(symbols)];
  let best: { account: AccountRef; overlap: string[] } | null = null;
  for (const account of fitting) {
    const known = symbolsByAccount.get(account.id) ?? new Set();
    const overlap = unique.filter((s) => known.has(s));
    if (overlap.length && (!best || overlap.length > best.overlap.length)) best = { account, overlap };
  }
  if (best) {
    return { kind: "existing", accountId: best.account.id, reason: `Simbol ${best.overlap.slice(0, 2).join(", ")} sebelumnya ada di akun ini` };
  }

  // 3. Only one account has the currency the import points to.
  if (currency) {
    const sameCurrency = accounts.filter((a) => a.currency === currency);
    if (sameCurrency.length === 1) {
      return { kind: "existing", accountId: sameCurrency[0].id, reason: `Satu-satunya akun ${CURRENCY_NAME[currency]}` };
    }
    if (sameCurrency.length === 0) {
      return {
        kind: "new",
        name: `Akun ${CURRENCY_NAME[currency]}`,
        number: null,
        broker: null,
        currency,
        reason: detected.currency ? `Laporan memakai ${currency}, belum ada akun ${currency}` : "Simbol berakhiran \"c\" biasanya akun cent",
      };
    }
  }

  // 4. The account used last, or the only one there is.
  const fallback = fitting.find((a) => a.id === lastUsedAccountId) ?? accounts.find((a) => a.id === lastUsedAccountId) ?? accounts[0];
  if (fallback) return { kind: "existing", accountId: fallback.id, reason: "Akun yang terakhir dipakai. Ganti kalau salah." };

  return { kind: "new", name: "Akun utama", number: null, broker: null, currency: currency ?? "USD", reason: "Belum ada akun. Pilih mata uangnya." };
}
