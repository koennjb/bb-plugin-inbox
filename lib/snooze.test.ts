import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { buildInbox } from "./inbox.ts";
import { buildWorkstreams } from "./workstreams.ts";
import { byWake, formatWake, nextWake, parseDateTimeLocal, snoozePresets } from "./snooze.ts";

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const HOUR = 3_600_000;

const ids = (now: number) => snoozePresets(now).map((p) => p.id);
const at = (now: number, id: string) => new Date(snoozePresets(now).find((p) => p.id === id)!.at);

test("presets: only the ones still ahead, in local time", () => {
  // Wednesday 2026-12-09 10:10: everything is on offer.
  const morning = local(2026, 12, 9, 10, 10);
  assert.deepEqual(ids(morning), ["later", "evening", "tomorrow", "next-week"]);
  assert.equal(at(morning, "later").getHours(), 13);
  assert.equal(at(morning, "later").getMinutes(), 30);
  assert.equal(at(morning, "evening").getHours(), 18);
  assert.equal(at(morning, "tomorrow").getDate(), 10);
  assert.equal(at(morning, "tomorrow").getHours(), 9);
  const monday = at(morning, "next-week");
  assert.equal(monday.getDay(), 1);
  assert.equal(monday.getDate(), 14);

  // 15:00: this evening is too close to "later today" to be its own choice.
  assert.deepEqual(ids(local(2026, 12, 9, 15)), ["later", "tomorrow", "next-week"]);
  // 19:00: "later today" would be tomorrow or too late.
  assert.deepEqual(ids(local(2026, 12, 9, 19)), ["tomorrow", "next-week"]);
});

test("next week is the Monday after tomorrow, never tomorrow itself", () => {
  const sunday = local(2026, 12, 13, 12);
  assert.equal(at(sunday, "tomorrow").getDay(), 1);
  assert.equal(at(sunday, "next-week").getDate(), 21);
  const monday = local(2026, 12, 14, 12);
  assert.equal(at(monday, "next-week").getDate(), 21);
});

test("formatWake says today, tomorrow, a weekday within the week, or a date", () => {
  const now = local(2026, 12, 9, 10);
  assert.match(formatWake(local(2026, 12, 9, 18), now), /^Today /);
  assert.match(formatWake(local(2026, 12, 10, 9), now), /^Tomorrow /);
  assert.match(formatWake(local(2026, 12, 14, 9), now), /^Mon /);
  assert.match(formatWake(local(2026, 12, 20, 9), now), /^Dec 20, /);
});

test("a typed time must be ahead of now", () => {
  const now = local(2026, 12, 9, 10);
  assert.equal(parseDateTimeLocal("2026-12-09T09:00", now), null);
  assert.equal(parseDateTimeLocal("", now), null);
  assert.equal(parseDateTimeLocal("2026-12-09T11:00", now), local(2026, 12, 9, 11));
});

test("nextWake ignores snoozes that already ended", () => {
  assert.equal(nextWake({ a: 5, b: 30, c: 20 }, 10), 20);
  assert.equal(nextWake({ a: 5 }, 10), null);
});

const NOW = 1_000 * HOUR;
const thread = (id: string, over: Partial<PluginSidebarThread> = {}): PluginSidebarThread =>
  ({
    id,
    projectId: "p",
    parentThreadId: null,
    isHidden: false,
    isArchived: false,
    hasPendingInteraction: false,
    isUnread: false,
    status: "idle",
    runtimeStatus: "ready",
    queuedWork: null,
    environment: null,
    activity: { backgroundCommands: 0 },
    latestAttentionAt: NOW - 10 * HOUR,
    updatedAt: NOW - 10 * HOUR,
    ...over,
  }) as unknown as PluginSidebarThread;
const sources = { byEnvironment: new Map(), byThread: new Map() };
const inbox = (threads: PluginSidebarThread[], snoozed: Record<string, number>, done: Record<string, number> = {}) =>
  buildInbox(threads, [], sources, done, snoozed, NOW);
const only = (items: ReturnType<typeof inbox>) => items.map((i) => `${i.thread.id}:${i.group}`);

test("a snooze hides the thread, new questions included, until its time", () => {
  const items = inbox(
    [thread("quiet"), thread("asking", { hasPendingInteraction: true }), thread("plain")],
    { quiet: NOW + HOUR, asking: NOW + 2 * HOUR },
  );
  assert.deepEqual(only(items).sort(), ["asking:snoozed", "plain:needs-you", "quiet:snoozed"]);
  assert.deepEqual(byWake(items.filter((i) => i.group === "snoozed")).map((i) => i.thread.id), ["quiet", "asking"]);
});

test("at its time a snoozed thread comes back in Needs you, first, whatever it was before", () => {
  const items = inbox(
    [
      thread("was-finished", { latestAttentionAt: NOW - 20 * HOUR }),
      thread("fresh", { latestAttentionAt: NOW - HOUR }),
    ],
    { "was-finished": NOW - HOUR / 2 },
    {},
  );
  assert.deepEqual(only(items), ["was-finished:needs-you", "fresh:needs-you"]);
  assert.equal(items[0]!.reason.kind, "woke");
  // Even a thread whose work is running stays in progress: the wake doesn't interrupt it.
  const running = inbox([thread("busy", { status: "active" })], { busy: NOW - HOUR });
  assert.deepEqual(only(running), ["busy:in-progress"]);
});

test("something newer than the wake time ends the woke state", () => {
  const items = inbox(
    [thread("replied", { latestAttentionAt: NOW - HOUR / 2 })],
    { replied: NOW - HOUR },
    { replied: NOW },
  );
  assert.equal(items[0]!.reason.kind, "done");
});

test("snoozed threads stay out of workstreams", () => {
  const items = inbox([thread("a", { sectionId: "s" } as Partial<PluginSidebarThread>), thread("b", { sectionId: "s" } as Partial<PluginSidebarThread>)], { a: NOW + HOUR });
  const sections = [{ id: "s", name: "s", updatedAt: 0 }] as never;
  const { open } = buildWorkstreams(items, sections, {}, {});
  assert.deepEqual(open[0]!.items.map((i) => i.thread.id), ["b"]);
});
