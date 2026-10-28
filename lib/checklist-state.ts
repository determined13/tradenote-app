/** Text plus occurrence identifies a rule across reorderings, additions and edits. */
export function checklistItemIds(items: string[]): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const occurrence = seen.get(item) ?? 0;
    seen.set(item, occurrence + 1);
    return JSON.stringify([item, occurrence]);
  });
}

export function checklistStorageKey(scope: string, day: string) {
  return `tradenote-checklist-v2:${encodeURIComponent(scope)}:${day}`;
}

/** Ignore old positional booleans and discard rules that no longer exist. */
export function restoreChecklist(raw: string | null, currentIds: string[]): string[] {
  try {
    const saved: unknown = JSON.parse(raw ?? "null");
    if (!Array.isArray(saved)) return [];
    const selected = new Set(saved.filter((id): id is string => typeof id === "string"));
    return currentIds.filter((id) => selected.has(id));
  } catch {
    return [];
  }
}
