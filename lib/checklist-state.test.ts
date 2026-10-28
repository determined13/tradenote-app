import { describe, expect, it } from "vitest";
import { checklistItemIds, checklistStorageKey, restoreChecklist } from "./checklist-state";

describe("daily checklist state", () => {
  it("preserves existing checks when adding or reordering rules and leaves new rules unchecked", () => {
    const checked = checklistItemIds(["Cek SL", "Cek risiko"]);
    const updated = checklistItemIds(["Aturan baru", "Cek risiko", "Cek SL"]);
    expect(restoreChecklist(JSON.stringify(checked), updated)).toEqual([updated[1], updated[2]]);
    expect(restoreChecklist(JSON.stringify(checked), checklistItemIds(["Cek TP", "Cek risiko"]))).toEqual([checked[1]]);
  });

  it("distinguishes duplicate rules and rejects legacy positional or corrupt data", () => {
    const ids = checklistItemIds(["Cek SL", "Cek SL"]);
    expect(ids[0]).not.toBe(ids[1]);
    expect(restoreChecklist(JSON.stringify([ids[0]]), ids)).toEqual([ids[0]]);
    for (const raw of ["[true,true]", "broken", "{}", null]) expect(restoreChecklist(raw, ids)).toEqual([]);
  });

  it("scopes checks to the user, account and day", () => {
    const first = checklistStorageKey("user-a:account-a", "2026-10-26");
    expect(checklistStorageKey("user-b:account-a", "2026-10-26")).not.toBe(first);
    expect(checklistStorageKey("user-a:account-b", "2026-10-26")).not.toBe(first);
    expect(checklistStorageKey("user-a:account-a", "2026-10-27")).not.toBe(first);
  });
});
