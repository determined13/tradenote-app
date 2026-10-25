"use client";

import { Trash2 } from "lucide-react";
import { hapusTrade } from "./actions";

export function DeleteTradeButton({ id, label }: { id: string; label: string }) {
  return (
    <form
      action={hapusTrade}
      onSubmit={(e) => {
        if (!confirm(`Hapus trade ${label}? Ini tidak bisa dibatalkan.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="id" value={id} />
      <button type="submit" className="text-muted hover:text-loss" aria-label={`Hapus trade ${label}`}>
        <Trash2 className="size-4" />
      </button>
    </form>
  );
}
