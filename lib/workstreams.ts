// Sorts inbox items into workstreams. A workstream is one of bb's own thread
// sections; a root thread is in one when its `sectionId` names it. Pure, like
// buildInbox, so the rules live in one place:
//
// - Items are the inbox's root items that aren't archived, snoozed or still
//   being dispatched (those keep their own strip or section). Threads in no workstream are
//   `loose`, done ones included.
// - A workstream lists its items by what they need: Needs you, then In
//   progress, then Done, newest first within each.
// - "Settled": it had work and every item left is done or archived. The inbox
//   offers to close a settled workstream; only you close one.
// - Closed: you closed it, and nothing new has come in since. Like done, a new
//   thread or a new reply in it brings it back, so a closed workstream can't
//   hide new work.
import type { PluginSidebarSection } from "@get-bb/plugin-sdk/app";
import type { ClosedMap, PinnedMap, SectionNote, SectionNotes } from "./contract";
import type { Group, InboxItem } from "./inbox";
import { workstreamKey } from "./view.ts";

export interface Workstream {
  section: PluginSidebarSection;
  items: InboxItem[];
  needsYou: number;
  inProgress: number;
  settled: boolean;
  /** The latest activity in it, for the time on its row and for ordering. */
  latestAt: number;
  /** A short muted note another plugin attached to this workstream's heading. */
  note?: SectionNote;
  /** When you pinned it; pinned workstreams lead the inbox. */
  pinnedAt?: number;
}

export interface Workstreams {
  open: Workstream[];
  closed: Workstream[];
  /** Items in no workstream, whatever their status. */
  loose: InboxItem[];
}

/** Where a workstream sits: the most urgent status among its threads. */
export type Status = "needs-you" | "in-progress" | "done";

export const statusOf = (needsYou: number, inProgress: number): Status =>
  needsYou > 0 ? "needs-you" : inProgress > 0 ? "in-progress" : "done";

/** A row of the inbox's workstream layout: a whole workstream, or a thread in none. */
export type StatusRow = { kind: "workstream"; workstream: Workstream } | { kind: "thread"; item: InboxItem };

export const threadRows = (items: readonly InboxItem[]): StatusRow[] => items.map((item) => ({ kind: "thread", item }));

/** The workstream layout's sections: each open workstream in the status of its most urgent thread, loose threads in their own. Newest first. */
export function statusSections(open: readonly Workstream[], loose: readonly InboxItem[]): Record<Status, StatusRow[]> {
  const sections: Record<Status, StatusRow[]> = { "needs-you": [], "in-progress": [], done: [] };
  const at = (row: StatusRow) => (row.kind === "workstream" ? row.workstream.latestAt : row.item.sortAt);
  for (const workstream of open) {
    sections[statusOf(workstream.needsYou, workstream.inProgress)].push({ kind: "workstream", workstream });
  }
  // buildWorkstreams leaves dispatching, snoozed and archived items out of `loose`.
  for (const item of loose) sections[item.group as Status].push({ kind: "thread", item });
  for (const rows of Object.values(sections)) rows.sort((a, b) => at(b) - at(a));
  return sections;
}

const ORDER: Record<Group, number> = { dispatching: 0, "needs-you": 1, "in-progress": 2, done: 3, snoozed: 4, archived: 5 };

export function buildWorkstreams(
  items: readonly InboxItem[],
  sections: readonly PluginSidebarSection[],
  closedAt: Readonly<ClosedMap>,
  notes: Readonly<SectionNotes>,
  pinned: Readonly<PinnedMap> = {},
): Workstreams {
  const known = new Set(sections.map((s) => s.id));
  const bySection = new Map<string, InboxItem[]>();
  const archivedIn = new Set<string>();
  const loose: InboxItem[] = [];
  for (const item of items) {
    const sectionId = item.thread.sectionId;
    const home = sectionId && known.has(sectionId) ? sectionId : null;
    if (item.group === "dispatching" || item.group === "snoozed") continue;
    if (item.group === "archived") {
      if (home) archivedIn.add(home);
      continue;
    }
    if (!home) {
      loose.push(item);
      continue;
    }
    bySection.set(home, [...(bySection.get(home) ?? []), item]);
  }

  const open: Workstream[] = [];
  const closed: Workstream[] = [];
  for (const section of sections) {
    const list = (bySection.get(section.id) ?? []).sort(
      (a, b) => ORDER[a.group] - ORDER[b.group] || b.sortAt - a.sortAt,
    );
    const workstream: Workstream = {
      section,
      items: list,
      // A section's own updatedAt moves on rename or when threads are filed, which isn't activity.
      latestAt: list.length > 0 ? Math.max(...list.map((i) => i.sortAt)) : section.updatedAt,
      needsYou: list.filter((i) => i.group === "needs-you").length,
      inProgress: list.filter((i) => i.group === "in-progress").length,
      settled: (list.length > 0 || archivedIn.has(section.id)) && list.every((i) => i.group === "done"),
      ...(notes[section.id] ? { note: notes[section.id] } : {}),
      ...(pinned[section.id] ? { pinnedAt: pinned[section.id] } : {}),
    };
    const at = closedAt[section.id] ?? 0;
    const newSinceClose = list.some((i) => i.thread.createdAt > at || i.thread.latestAttentionAt > at);
    if (at > 0 && !newSinceClose) closed.push(workstream);
    else open.push(workstream);
  }
  // What needs you first, then what's moving, then the most recently touched.
  open.sort((a, b) => b.needsYou - a.needsYou || b.inProgress - a.inProgress || b.latestAt - a.latestAt);
  closed.sort((a, b) => (closedAt[b.section.id] ?? 0) - (closedAt[a.section.id] ?? 0));
  loose.sort((a, b) => ORDER[a.group] - ORDER[b.group] || b.sortAt - a.sortAt);
  return { open, closed, loose };
}

/**
 * The key a workstream's inbox row goes by, which is also what opening it opens: its one thread
 * when it has exactly one (most app workstreams), else the workstream's view.
 */
export const workstreamRowKey = (workstream: Workstream): string =>
  workstream.items.length === 1 ? workstream.items[0]!.thread.id : workstreamKey(workstream.section.id);

/** The label to save for a rename, or null when there's nothing to save (empty or unchanged). */
export const renamedLabel = (current: string, input: string): string | null => {
  const next = input.trim();
  return next && next !== current ? next : null;
};
