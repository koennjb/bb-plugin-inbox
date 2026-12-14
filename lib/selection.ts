// Multi-select in the inbox list. Pure, like buildInbox, so the rules live in one place:
//
// - Only thread rows that can still be archived are selectable. Workstream
//   rows and archived threads never are.
// - Shift-click selects the run between the last clicked row (the anchor) and
//   this one, in on-screen order.
// - A section's "select all" selects every selectable row in it; when they
//   all are already, it clears them.
import type { InboxItem } from "./inbox";
import type { StatusRow } from "./workstreams.ts";

export const isSelectable = (item: InboxItem) => !item.thread.isArchived;

/** The selectable thread ids among a section's rows, in order. */
export const selectableIds = (rows: readonly StatusRow[]): string[] =>
  rows.flatMap((row) => (row.kind === "thread" && isSelectable(row.item) ? [row.item.thread.id] : []));

/** `selected` with every id in `ids` added, or removed when `on` is false. */
export function setMany(selected: ReadonlySet<string>, ids: readonly string[], on: boolean): Set<string> {
  const next = new Set(selected);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}

/** The ids from `anchor` to `target` inclusive, in `order`; just `target` when either is missing. */
export function rangeBetween(order: readonly string[], anchor: string | null, target: string): string[] {
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(target);
  if (from === -1 || to === -1) return [target];
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/**
 * `selected` after clicking `target`: a range from `anchor` adds the run, a plain click toggles it.
 * With nothing selected a range starts fresh, so a cleared selection's old anchor is ignored.
 */
export function tick(selected: ReadonlySet<string>, order: readonly string[], anchor: string | null, target: string, range: boolean): Set<string> {
  if (range && selected.size > 0) return setMany(selected, rangeBetween(order, anchor, target), true);
  return setMany(selected, [target], !selected.has(target));
}

/** How much of `ids` is selected: for a section checkbox. */
export function selectionState(ids: readonly string[], selected: ReadonlySet<string>): "none" | "some" | "all" {
  const n = ids.filter((id) => selected.has(id)).length;
  return n === 0 ? "none" : n === ids.length ? "all" : "some";
}

/** `selected` without ids that are no longer selectable (archived, gone), or the same set when none changed. */
export function pruneSelection(selected: ReadonlySet<string>, selectable: ReadonlySet<string>): ReadonlySet<string> {
  const kept = [...selected].filter((id) => selectable.has(id));
  return kept.length === selected.size ? selected : new Set(kept);
}
