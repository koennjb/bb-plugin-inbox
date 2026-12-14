import { test } from "node:test";
import assert from "node:assert/strict";
import { pruneSelection, rangeBetween, selectableIds, selectionState, setMany, tick } from "./selection.ts";
import type { InboxItem } from "./inbox";
import type { StatusRow } from "./workstreams.ts";

const row = (id: string, isArchived = false): StatusRow =>
  ({ kind: "thread", item: { thread: { id, isArchived } } as unknown as InboxItem });

test("only unarchived thread rows are selectable", () => {
  const workstream = { kind: "workstream", workstream: {} } as unknown as StatusRow;
  assert.deepEqual(selectableIds([row("a"), workstream, row("b", true), row("c")]), ["a", "c"]);
});

test("shift-click selects the run between the anchor and the target, either way round", () => {
  const order = ["a", "b", "c", "d"];
  assert.deepEqual(rangeBetween(order, "b", "d"), ["b", "c", "d"]);
  assert.deepEqual(rangeBetween(order, "d", "b"), ["b", "c", "d"]);
  assert.deepEqual(rangeBetween(order, null, "c"), ["c"]);
  assert.deepEqual(rangeBetween(order, "gone", "c"), ["c"]);
  assert.deepEqual([...tick(new Set(["b"]), order, "b", "d", true)].sort(), ["b", "c", "d"]);
  assert.deepEqual([...tick(new Set(), order, "b", "d", true)], ["d"]);
});

test("a section's state and select-all toggling", () => {
  const ids = ["a", "b"];
  assert.equal(selectionState(ids, new Set()), "none");
  assert.equal(selectionState(ids, new Set(["a", "x"])), "some");
  assert.equal(selectionState(ids, new Set(["a", "b"])), "all");
  assert.deepEqual([...setMany(new Set(["x"]), ids, true)].sort(), ["a", "b", "x"]);
  assert.deepEqual([...setMany(new Set(["a", "b", "x"]), ids, false)], ["x"]);
});

test("pruning drops ids that can no longer be archived and keeps the same set when nothing changed", () => {
  const selected = new Set(["a", "b"]);
  assert.equal(pruneSelection(selected, new Set(["a", "b", "c"])), selected);
  assert.deepEqual([...pruneSelection(selected, new Set(["a"]))], ["a"]);
});
