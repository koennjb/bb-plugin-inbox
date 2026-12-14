import { test } from "node:test";
import assert from "node:assert/strict";
import type { InboxItem } from "./inbox.ts";
import { pinnedItems, pinWorkstreams } from "./pins.ts";
import { statusSections, type StatusRow, type Workstream } from "./workstreams.ts";

const item = (id: string, pin: { pinnedAt?: number; pinSortKey?: string } | null, group: InboxItem["group"] = "needs-you"): InboxItem =>
  ({
    group,
    sortAt: 0,
    thread: { id, isPinned: !!pin, pinnedAt: pin?.pinnedAt ?? null, pinSortKey: pin?.pinSortKey ?? null },
  }) as unknown as InboxItem;

const workstream = (id: string, items: InboxItem[], pinnedAt?: number): Workstream =>
  ({
    section: { id, name: id },
    items,
    latestAt: 0,
    needsYou: items.filter((i) => i.group === "needs-you").length,
    inProgress: 0,
    settled: false,
    ...(pinnedAt ? { pinnedAt } : {}),
  }) as unknown as Workstream;

const keys = (rows: StatusRow[]) => rows.map((r) => (r.kind === "workstream" ? `ws:${r.workstream.section.id}` : r.item.thread.id));

test("pins sort keyed by pinSortKey, then unkeyed newest pin first; archived, dispatching and snoozed are left out", () => {
  const sorted = pinnedItems([
    item("old", { pinnedAt: 1 }),
    item("b", { pinSortKey: "b", pinnedAt: 9 }),
    item("new", { pinnedAt: 5 }),
    item("a", { pinSortKey: "a", pinnedAt: 1 }),
    item("unpinned", null),
    item("archived", { pinnedAt: 7 }, "archived"),
    item("dispatching", { pinnedAt: 7 }, "dispatching"),
    item("snoozed", { pinnedAt: 7 }, "snoozed"),
  ]);
  assert.deepEqual(sorted.map((i) => i.thread.id), ["a", "b", "new", "old"]);
});

test("the workstream layout hoists pinned workstreams, then pinned threads, and each appears once", () => {
  const loosePin = item("loose-pin", { pinnedAt: 3 });
  const looseOther = item("loose", null);
  const inPin = item("in-pin", { pinnedAt: 4 });
  const plain = workstream("plain", [item("x", null)]);
  const old = workstream("old", [item("o1", null), item("o2", null)], 1);
  const recent = workstream("recent", [item("r1", null), item("r2", null)], 2);
  // Two threads, one pinned: the workstream row stays, and the thread is hoisted too.
  const mixed = workstream("mixed", [inPin, item("m2", null)]);
  // Its one thread is pinned: the thread's row stands for the workstream.
  const solo = workstream("solo", [item("solo-thread", { pinnedAt: 9 })], 8);

  const out = pinWorkstreams([plain, old, recent, mixed, solo], [loosePin, looseOther]);
  assert.deepEqual(keys(out.pinned), ["ws:recent", "ws:old", "solo-thread", "in-pin", "loose-pin"]);
  const left = statusSections(out.open, out.loose)["needs-you"];
  assert.deepEqual(keys(left).sort(), ["loose", "ws:mixed", "ws:plain"]);
});
