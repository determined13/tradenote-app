"use client";

import { Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { hapusBanyakTrade } from "./actions";

/**
 * Wraps the trades table: rows have checkboxes named "ids", and each row's
 * trash button submits only its own id. Confirms before anything is deleted.
 */
export function BulkDeleteForm({ total, children }: { total: number; children: React.ReactNode }) {
  const form = useRef<HTMLFormElement>(null);
  const [selected, setSelected] = useState(0);

  const countChecked = () => form.current?.querySelectorAll<HTMLInputElement>('input[name="ids"]:checked').length ?? 0;

  function setAll(checked: boolean) {
    form.current?.querySelectorAll<HTMLInputElement>('input[name="ids"]').forEach((box) => (box.checked = checked));
    setSelected(countChecked());
  }

  return (
    <form
      ref={form}
      action={hapusBanyakTrade}
      onChange={() => setSelected(countChecked())}
      onSubmit={(e) => {
        const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        const single = submitter?.name === "id";
        const message = single
          ? "Hapus trade ini? Ini tidak bisa dibatalkan."
          : `Hapus ${selected} trade terpilih? Ini tidak bisa dibatalkan.`;
        if ((!single && selected === 0) || !confirm(message)) e.preventDefault();
      }}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2 text-muted">
          <input
            type="checkbox"
            checked={selected > 0 && selected === total}
            ref={(box) => {
              if (box) box.indeterminate = selected > 0 && selected < total;
            }}
            onChange={(e) => setAll(e.target.checked)}
            className="size-4 accent-[var(--loss)]"
          />
          {selected ? `${selected} dari ${total} dipilih` : `Pilih semua (${total})`}
        </label>
        {selected > 0 && (
          <button type="submit" className="flex items-center gap-1.5 rounded-lg border border-loss/40 px-3 py-1.5 text-loss hover:bg-loss/10">
            <Trash2 className="size-4" /> Hapus terpilih
          </button>
        )}
      </div>
      {children}
    </form>
  );
}
