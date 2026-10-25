"use client";

import { Check, Plus } from "lucide-react";
import { useState, useTransition } from "react";
import { tambahAturan } from "./actions";

/** Rules suggested by the advice engine, one click to add to the checklist. */
export function RulesFromData({ rules, checklist }: { rules: { rule: string; title: string }[]; checklist: string[] }) {
  const [added, setAdded] = useState<Set<string>>(new Set(checklist));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!rules.length) return <p className="text-sm text-muted">Belum ada aturan baru dari datamu. Pertahankan yang sudah ada.</p>;

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {rules.map(({ rule, title }) => {
          const done = added.has(rule);
          return (
            <li key={rule} className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm">
              <span>
                <span className="block">{rule}</span>
                <span className="text-xs text-muted">dari: {title}</span>
              </span>
              <button
                type="button"
                disabled={done || pending}
                onClick={() =>
                  startTransition(async () => {
                    const result = await tambahAturan(rule);
                    if (result.ok) {
                      setAdded(new Set([...added, rule]));
                      setError(null);
                    } else setError(result.error ?? "Gagal menambahkan.");
                  })
                }
                className={`flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-xs ${done ? "border-profit/40 text-profit" : "border-border text-muted hover:text-foreground"}`}
              >
                {done ? <Check className="size-3.5" /> : <Plus className="size-3.5" />}
                {done ? "Di checklist" : "Tambah"}
              </button>
            </li>
          );
        })}
      </ul>
      {error && <p role="alert" className="text-sm text-loss">{error}</p>}
    </div>
  );
}
