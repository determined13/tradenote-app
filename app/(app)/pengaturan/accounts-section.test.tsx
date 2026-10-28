// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TradingAccount } from "@/lib/types/trade";
import { AccountsSection } from "./accounts-section";
import { simpanAkun, type SettingsState } from "./actions";

vi.mock("./actions", () => ({
  simpanAkun: vi.fn(),
  hapusAkun: vi.fn(),
  kosongkanAkun: vi.fn(),
}));

const saveAccount = vi.mocked(simpanAkun);

function account(overrides: Partial<TradingAccount> = {}): TradingAccount {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    user_id: "00000000-0000-4000-8000-000000000099",
    name: "Local test account",
    broker: null,
    account_number: "123456",
    currency: "USD",
    starting_balance: 1000,
    max_daily_loss: null,
    created_at: "2026-10-01T00:00:00.000Z",
    broker_utc_offset_minutes: null,
    ...overrides,
  };
}

function deferredSave() {
  let resolve!: (state: SettingsState) => void;
  const promise = new Promise<SettingsState>((done) => { resolve = done; });
  saveAccount.mockImplementationOnce(() => promise);
  return { resolve };
}

describe("account settings form actions", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    saveAccount.mockReset();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function render(accounts: TradingAccount[]) {
    await act(async () => { root.render(<AccountsSection accounts={accounts} tradeCounts={{}} />); });
  }

  function formFor(id: string): HTMLFormElement {
    const idInput = container.querySelector<HTMLInputElement>(`input[name="id"][value="${id}"]`);
    expect(idInput?.form).toBeTruthy();
    return idInput!.form!;
  }

  function select(form: HTMLFormElement, name: string): HTMLSelectElement {
    const field = form.elements.namedItem(name);
    expect(field).toBeInstanceOf(HTMLSelectElement);
    return field as HTMLSelectElement;
  }

  async function choose(field: HTMLSelectElement, value: string) {
    await act(async () => {
      field.value = value;
      field.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  async function submit(form: HTMLFormElement) {
    await act(async () => { form.requestSubmit(); });
    expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  }

  it("keeps each saved offset after React resets the action form and props are revalidated", async () => {
    let saved = account();
    await render([saved]);
    const form = formFor(saved.id);
    const offset = select(form, "broker_utc_offset_minutes");
    const reset = vi.spyOn(form, "reset");
    expect(offset.value).toBe("");

    for (const value of ["120", "180", "0", ""]) {
      const pending = deferredSave();
      await choose(offset, value);
      await submit(form);

      const submitted = saveAccount.mock.lastCall![1];
      expect(submitted.get("id")).toBe(saved.id);
      expect(submitted.get("broker_utc_offset_minutes")).toBe(value);

      saved = { ...saved, broker_utc_offset_minutes: value === "" ? null : Number(value) };
      await act(async () => {
        root.render(<AccountsSection accounts={[saved]} tradeCounts={{}} />);
        pending.resolve({ ok: true });
      });

      expect(reset).toHaveBeenCalled();
      expect(select(formFor(saved.id), "broker_utc_offset_minutes").value).toBe(value);
      expect(form.querySelector('[role="status"]')?.textContent).toBe("Tersimpan.");
      expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
      reset.mockClear();
    }

    // A later save without touching the select must submit the displayed value.
    saveAccount.mockResolvedValueOnce({ ok: true });
    await act(async () => { form.requestSubmit(); });
    expect(saveAccount.mock.lastCall![1].get("broker_utc_offset_minutes")).toBe("");
    expect(offset.value).toBe("");
  });

  it("retains the selected draft after a save failure and submits it again on retry", async () => {
    const saved = account({ broker_utc_offset_minutes: 120 });
    await render([saved]);
    const form = formFor(saved.id);
    const offset = select(form, "broker_utc_offset_minutes");
    const currency = select(form, "currency");
    const pending = deferredSave();
    await choose(offset, "180");
    await choose(currency, "USC");
    await submit(form);
    await act(async () => { pending.resolve({ error: "Gagal menyimpan akun. Coba lagi." }); });

    expect(form.querySelector('[role="alert"]')?.textContent).toBe("Gagal menyimpan akun. Coba lagi.");
    expect(offset.value).toBe("180");
    expect(currency.value).toBe("USC");

    saveAccount.mockResolvedValueOnce({ ok: true });
    await act(async () => { form.requestSubmit(); });
    expect(saveAccount.mock.lastCall![1].get("broker_utc_offset_minutes")).toBe("180");
    expect(saveAccount.mock.lastCall![1].get("currency")).toBe("USC");
  });

  it("keeps a saved currency through automatic resets and subsequent saves", async () => {
    let saved = account({ broker_utc_offset_minutes: 120 });
    await render([saved]);
    const form = formFor(saved.id);
    const currency = select(form, "currency");

    for (const value of ["USC", "IDR", "USD"] as const) {
      const pending = deferredSave();
      await choose(currency, value);
      await submit(form);
      expect(saveAccount.mock.lastCall![1].get("currency")).toBe(value);

      saved = { ...saved, currency: value };
      await act(async () => {
        root.render(<AccountsSection accounts={[saved]} tradeCounts={{}} />);
        pending.resolve({ ok: true });
      });
      expect(currency.value).toBe(value);
      expect(select(form, "broker_utc_offset_minutes").value).toBe("120");
    }
  });

  it("preserves another account's unsaved selections when one account is saved", async () => {
    const first = account();
    const second = account({ id: "00000000-0000-4000-8000-000000000002", name: "Second local account", broker_utc_offset_minutes: 420 });
    await render([first, second]);
    const firstForm = formFor(first.id);
    const secondForm = formFor(second.id);
    const pending = deferredSave();

    await choose(select(firstForm, "broker_utc_offset_minutes"), "120");
    await choose(select(secondForm, "broker_utc_offset_minutes"), "180");
    await choose(select(secondForm, "currency"), "USC");
    await submit(firstForm);
    await act(async () => {
      root.render(<AccountsSection accounts={[{ ...first, broker_utc_offset_minutes: 120 }, { ...second }]} tradeCounts={{}} />);
      pending.resolve({ ok: true });
    });

    expect(select(firstForm, "broker_utc_offset_minutes").value).toBe("120");
    expect(select(secondForm, "broker_utc_offset_minutes").value).toBe("180");
    expect(select(secondForm, "currency").value).toBe("USC");

    saveAccount.mockResolvedValueOnce({ ok: true });
    await act(async () => { secondForm.requestSubmit(); });
    expect(saveAccount.mock.lastCall![1].get("id")).toBe(second.id);
    expect(saveAccount.mock.lastCall![1].get("broker_utc_offset_minutes")).toBe("180");
    expect(saveAccount.mock.lastCall![1].get("currency")).toBe("USC");
  });
});
