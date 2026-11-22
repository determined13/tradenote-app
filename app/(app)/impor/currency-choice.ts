"use client";

// The account currency the user picked for screenshots, remembered in this
// browser. Default IDR. Read through useSyncExternalStore so the server render
// (always the default) and the browser agree, with no hydration mismatch.

import { useCallback, useSyncExternalStore } from "react";
import type { AccountCurrency } from "@/lib/types/trade";

const KEY = "tradenote:screenshot-currency:v1";
const EVENT = "tradenote:screenshot-currency";
export const DEFAULT_SCREENSHOT_CURRENCY: AccountCurrency = "IDR";
/** The latest pick in this tab, for browsers that block storage. */
let memory: AccountCurrency | null = null;

function read(): AccountCurrency {
  try {
    const value = localStorage.getItem(KEY);
    if (value === "IDR" || value === "USD" || value === "USC") return value;
  } catch {
    // Storage blocked: fall back to this tab's memory.
  }
  return memory ?? DEFAULT_SCREENSHOT_CURRENCY;
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(EVENT, onChange);
  };
}

export function useScreenshotCurrency(): [AccountCurrency, (currency: AccountCurrency) => void] {
  const currency = useSyncExternalStore(subscribe, read, () => DEFAULT_SCREENSHOT_CURRENCY);
  const set = useCallback((next: AccountCurrency) => {
    memory = next;
    try {
      localStorage.setItem(KEY, next);
    } catch {
      // Storage blocked: the choice still applies until the page is closed.
    }
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [currency, set];
}
