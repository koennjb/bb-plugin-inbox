// What the inbox keeps at the top. Pure, like buildInbox, so the rules live in one place:
//
// - A pinned thread is hoisted into the Pinned section, out of its status or
//   workstream position. Archived, snoozed and still-dispatching items stay
//   where they are: pinning isn't what they are about.
// - Pinned threads sort the way bb sorts its own: keyed pins by `pinSortKey`,
//   then the rest by `pinnedAt`, newest pin first.
// - bb can't pin a thread section, so a pinned workstream is state we keep
//   (`Workstream.pinnedAt`). Pinned workstreams lead the Pinned section, newest pin first.
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { InboxItem } from "./inbox";
import { threadRows, type StatusRow, type Workstream } from "./workstreams.ts";

export const isPinnedItem = (item: InboxItem) =>
  item.thread.isPinned && item.group !== "archived" && item.group !== "dispatching" && item.group !== "snoozed";

function comparePins(a: PluginSidebarThread, b: PluginSidebarThread): number {
  if (a.pinSortKey !== null && b.pinSortKey !== null) return a.pinSortKey < b.pinSortKey ? -1 : a.pinSortKey > b.pinSortKey ? 1 : 0;
  if (a.pinSortKey !== null) return -1;
  if (b.pinSortKey !== null) return 1;
  return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
}

/** The pinned threads among `items`, in bb's pin order. */
export const pinnedItems = (items: readonly InboxItem[]): InboxItem[] =>
  items.filter(isPinnedItem).sort((a, b) => comparePins(a.thread, b.thread));

/**
 * The workstream layout's Pinned rows, and what is left for its status
 * sections. A workstream whose one thread is hoisted gives its row up: that
 * row is the thread's own.
 */
export function pinWorkstreams(
  open: readonly Workstream[],
  loose: readonly InboxItem[],
): { pinned: StatusRow[]; open: Workstream[]; loose: InboxItem[] } {
  const threads = pinnedItems([...loose, ...open.flatMap((w) => w.items)]);
  const hoisted = new Set(threads.map((i) => i.thread.id));
  const stays = (w: Workstream) => !(w.items.length === 1 && hoisted.has(w.items[0]!.thread.id));
  const pinnedWorkstreams = open
    .filter((w) => w.pinnedAt !== undefined && stays(w))
    .sort((a, b) => b.pinnedAt! - a.pinnedAt!);
  const taken = new Set(pinnedWorkstreams.map((w) => w.section.id));
  return {
    pinned: [
      ...pinnedWorkstreams.map((workstream): StatusRow => ({ kind: "workstream", workstream })),
      ...threadRows(threads),
    ],
    open: open.filter((w) => stays(w) && !taken.has(w.section.id)),
    loose: loose.filter((i) => !hoisted.has(i.thread.id)),
  };
}
