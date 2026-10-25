"use client";

import { CheckCircle2, Circle } from "lucide-react";
import { useEffect, useState } from "react";

/** Pre-trade checklist. Ticks are kept in this browser for the current day only. */
export function Checklist({ items, today }: { items: string[]; today: string }) {
  const storageKey = `tradenote-checklist-${today}`;
  const [checked, setChecked] = useState<boolean[]>(() => items.map(() => false));

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore from storage after hydration
      if (Array.isArray(saved) && saved.length === items.length) setChecked(saved.map(Boolean));
    } catch {
      // Storage blocked or corrupt: start unticked.
    }
  }, [storageKey, items.length]);

  function toggle(index: number) {
    const next = checked.map((v, i) => (i === index ? !v : v));
    setChecked(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Ignore: ticks just won't survive a reload.
    }
  }

  const done = checked.filter(Boolean).length;
  const ready = done === items.length && items.length > 0;

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-1">
        {items.map((item, i) => (
          <li key={`${i}-${item}`}>
            <button
              type="button"
              onClick={() => toggle(i)}
              aria-pressed={checked[i]}
              className="flex w-full items-start gap-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-surface-2"
            >
              {checked[i] ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-profit" />
              ) : (
                <Circle className="mt-0.5 size-4 shrink-0 text-muted" />
              )}
              <span className={checked[i] ? "text-muted line-through" : ""}>{item}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className={`rounded-lg px-3 py-2 text-sm ${ready ? "bg-profit/10 text-profit" : "bg-surface-2 text-muted"}`}>
        {ready ? "Semua aturan terpenuhi. Silakan entry sesuai plan." : `${done} dari ${items.length} sudah dicentang.`}
      </p>
    </div>
  );
}
