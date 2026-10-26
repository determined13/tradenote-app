import { describe, expect, it } from "vitest";
import { currencyFromSymbols, sameBrokerName, suggestAccount, toAccountCurrency, type AccountRef } from "./accounts";

const idr: AccountRef = { id: "idr", name: "Akun utama", currency: "IDR", account_number: null };
const hf: AccountRef = { id: "hf", name: "HF Markets 223021903", currency: "USC", account_number: "223021903", broker: "HF Markets" };
const usd: AccountRef = { id: "usd", name: "Exness", currency: "USD", account_number: "998877" };

const none = { number: null, currency: null, broker: null };
const symbolsByAccount = new Map([
  ["idr", new Set(["#XMRUSD"])],
  ["hf", new Set(["XAUUSDc"])],
  ["usd", new Set(["XAUUSDm", "EURUSDm"])],
]);
const base = { accounts: [idr, hf, usd], symbolsByAccount, lastUsedAccountId: "usd" };

describe("suggestAccount", () => {
  it("uses the account number printed in a report", () => {
    expect(suggestAccount({ ...base, detected: { number: "223021903", currency: "USC", broker: "HF Markets" }, symbols: ["XAUUSDc"] })).toEqual({
      kind: "existing",
      accountId: "hf",
      reason: "Nomor akun 223021903 dari laporan",
    });
  });

  it("does not merge the same login number at another broker (audit #8)", () => {
    expect(suggestAccount({ ...base, detected: { number: "223021903", currency: "USC", broker: "Other Broker" }, symbols: ["XAUUSDc"] })).toMatchObject({
      kind: "new",
      name: "Other Broker 223021903",
    });
    // Without a broker in the report, the number still finds the account.
    expect(suggestAccount({ ...base, detected: { number: "223021903", currency: null, broker: null }, symbols: [] })).toMatchObject({
      kind: "existing",
      accountId: "hf",
    });
  });

  it("proposes a new account for an unknown account number", () => {
    expect(suggestAccount({ ...base, detected: { number: "555", currency: "USC", broker: "HF Markets" }, symbols: ["XAUUSDc"] })).toMatchObject({
      kind: "new",
      name: "HF Markets 555",
      number: "555",
      currency: "USC",
    });
  });

  it("matches screenshots by symbols traded in an account before", () => {
    expect(suggestAccount({ ...base, detected: none, symbols: ["#XMRUSD", "#XMRUSD"] })).toMatchObject({ kind: "existing", accountId: "idr" });
    expect(suggestAccount({ ...base, detected: none, symbols: ["EURUSDm"] })).toMatchObject({ kind: "existing", accountId: "usd" });
  });

  it("uses the cent suffix when symbols are new", () => {
    expect(suggestAccount({ ...base, detected: none, symbols: ["GBPUSDc"] })).toMatchObject({ kind: "existing", accountId: "hf" });
    expect(suggestAccount({ ...base, accounts: [idr, usd], detected: none, symbols: ["GBPUSDc"] })).toMatchObject({
      kind: "new",
      currency: "USC",
    });
  });

  it("falls back to the last used account", () => {
    expect(suggestAccount({ ...base, detected: none, symbols: ["BTCUSD"] })).toMatchObject({ kind: "existing", accountId: "usd" });
  });

  it("proposes a first account when there is none", () => {
    expect(suggestAccount({ accounts: [], symbolsByAccount: new Map(), lastUsedAccountId: null, detected: none, symbols: ["XAUUSD"] })).toMatchObject({
      kind: "new",
      name: "Akun utama",
      currency: "USD",
    });
  });

  it("never picks an account whose currency contradicts the report", () => {
    // Report says USD; the symbol was seen in the IDR account, but currencies differ.
    expect(suggestAccount({ ...base, detected: { number: null, currency: "USD", broker: null }, symbols: ["#XMRUSD"] })).toMatchObject({
      kind: "existing",
      accountId: "usd",
    });
  });
});

describe("helpers", () => {
  it("compares broker names loosely", () => {
    expect(sameBrokerName("HF Markets", "hf-markets")).toBe(true);
    expect(sameBrokerName("HF Markets", "Exness")).toBe(false);
    expect(sameBrokerName(null, null)).toBe(true);
  });

  it("reads currencies and cent symbols", () => {
    expect(toAccountCurrency(" usc ")).toBe("USC");
    expect(toAccountCurrency("EUR")).toBeNull();
    expect(currencyFromSymbols(["XAUUSDc", "EURUSDc", "BTCUSD"])).toBe("USC");
    expect(currencyFromSymbols(["XAUUSD", "#XMRUSD"])).toBeNull();
  });
});
