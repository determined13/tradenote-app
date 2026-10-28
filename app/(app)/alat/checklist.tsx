"use client";

import { CheckCircle2, Circle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { checklistItemIds, checklistStorageKey, restoreChecklist } from "@/lib/checklist-state";

/** Pre-trade checklist. Ticks are kept in this browser for the current day only. */
export function Checklist({ items, today, scope }: { items: string[]; today: string; scope: string }) {
  const storageKey = checklistStorageKey(scope, today);
  const itemIds = useMemo(() => checklistItemIds(items), [items]);
  const [state, setState] = useState<{ scope: string; checked: string[] }>({ scope: storageKey, checked: [] });
  const checked = new Set(state.scope === storageKey ? state.checked : []);

  useEffect(() => {
    try {
      const restored = restoreChecklist(localStorage.getItem(storageKey), itemIds);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore scoped browser storage after hydration
      setState({ scope: storageKey, checked: restored });
      localStorage.setItem(storageKey, JSON.stringify(restored));
    } catch {
      // Storage blocked or corrupt: start unticked.
    }
  }, [storageKey, itemIds]);

  function toggle(index: number) {
    const toggled = itemIds[index];
    const next = itemIds.filter((id) => id === toggled ? !checked.has(id) : checked.has(id));
    setState({ scope: storageKey, checked: next });
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Ignore: ticks just won't survive a reload.
    }
  }

  const done = itemIds.filter((id) => checked.has(id)).length;
  const ready = done === items.length && items.length > 0;

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-1">
        {items.map((item, i) => (
          <li key={itemIds[i]}>
            <button
              type="button"
              onClick={() => toggle(i)}
              aria-pressed={checked.has(itemIds[i])}
              className="flex w-full items-start gap-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-surface-2"
            >
              {checked.has(itemIds[i]) ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-profit" />
              ) : (
                <Circle className="mt-0.5 size-4 shrink-0 text-muted" />
              )}
              <span className={checked.has(itemIds[i]) ? "text-muted line-through" : ""}>{item}</span>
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
