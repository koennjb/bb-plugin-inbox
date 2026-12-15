// Sorts bb's threads into the inbox. It is pure, so the rules live in
// one place:
//
// - Only root threads are items. Sub-threads roll up under their root and
//   never ask for the user on their own. Their parent handles them.
// - "Dispatching": a dispatcher still deciding where your request goes. It
//   stands in for the work until it starts a thread; then its workers replace
//   it (and the server archives it), unless it stopped to ask you something.
// - "In progress": anything in the tree is running, or a dispatcher is still
//   deciding. A thread that went idle but still has a background command
//   running stays here too (unless it asks a question): it isn't waiting on you.
// - "Needs you": the root waits on a question or approval, or nothing in its
//   tree is running and you haven't closed it out. Looking at it doesn't
//   change that; only acting on it does.
// - "Done": only when you marked it done, and there's no unread reply since.
//   Nothing else moves a thread here: a thread whose PRs all merged or closed
//   stays in Needs you until you act on it. A new reply always brings a done
//   item back, so an old "done" can't hide a new question. Sub-threads'
//   blockers stay with their parent: it handles them and tells you if it
//   needs you.
//
// - "Snoozed": you asked not to see it until a time (see snooze.ts). It sits
//   in its own section, soonest wake first, whatever else happens to it. At
//   the wake time it lands in Needs you, unless it is running (then it is in
//   progress), until you act on it: reply, mark it done, or snooze it again.
//
// - "Archived": archived roots. A dispatcher that handed off is hidden from
//   here too (its workers link back to it). Loaded a page at a time; the
//   section starts collapsed.
//
// Acting means replying (it goes back to In progress), marking it done, or
// archiving it.
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { Route } from "./contract";
import type { PullRequest } from "./pull-requests";

export type Group = "dispatching" | "needs-you" | "in-progress" | "done" | "snoozed" | "archived";

export type Reason =
  | { kind: "question" }
  | { kind: "pr-ready"; pr: PullRequest; ready: number }
  | { kind: "finished"; unread: boolean }
  | { kind: "dispatching" }
  | { kind: "dispatcher-replied" }
  | { kind: "working"; subThreads: number; running: number }
  | { kind: "background"; commands: number }
  | { kind: "done"; pr: PullRequest | null }
  | { kind: "snoozed"; until: number }
  | { kind: "woke"; at: number }
  | { kind: "archived" };

export interface InboxItem {
  thread: PluginSidebarThread;
  descendants: readonly PluginSidebarThread[];
  group: Group;
  reason: Reason;
  /** True while the item is a dispatcher that hasn't started any work yet. */
  isDispatcher: boolean;
  /** For work a dispatcher started: that dispatcher's thread id. */
  dispatchedBy: string | null;
  /** Every PR the tree opened, most relevant first (open, draft, merged, closed). */
  prs: readonly PullRequest[];
  /** The most relevant of them, whatever its state. */
  pr: PullRequest | null;
  /** When the item last changed in a way worth sorting by. */
  sortAt: number;
}

const BUSY = new Set(["starting", "active", "stopping", "pending"]);
export const isBusy = (t: PluginSidebarThread) => BUSY.has(t.status);

export interface ThreadStatus {
  label: string;
  /** A bb color token for the dot. */
  color: string;
  /** Show bb's spinner instead of a dot. */
  busy: boolean;
}

/** What one thread is doing right now, in a word. */
export function threadStatus(t: PluginSidebarThread): ThreadStatus {
  const quiet = "--muted-foreground";
  if (t.hasPendingInteraction) return { label: "Waiting for you", color: "--attention", busy: false };
  if (t.runtimeStatus === "provisioning") return { label: "Provisioning", color: quiet, busy: false };
  if (t.runtimeStatus === "waiting-for-host") return { label: "Waiting for host", color: quiet, busy: false };
  if (t.status === "error" || t.runtimeStatus === "error" || t.queuedWork === "failed") {
    return { label: "Error", color: "--destructive-text", busy: false };
  }
  if (isBusy(t)) return { label: "Working", color: "--timeline-accent", busy: true };
  if (t.queuedWork === "waiting") return { label: "Queued", color: "--timeline-accent", busy: false };
  if (t.isArchived) return { label: "Archived", color: quiet, busy: false };
  return { label: "Idle", color: quiet, busy: false };
}

/** Where PRs come from: bb's PR for each environment's branch, and every PR each thread opened. */
export interface PullRequestSources {
  byEnvironment: ReadonlyMap<string, PullRequest>;
  byThread: ReadonlyMap<string, readonly PullRequest[]>;
}

const PR_RANK: Record<string, number> = { open: 0, queued: 1, draft: 2, merged: 3, closed: 4 };

/** bb marks a PR in a merge queue with a flag beside "open"; ours says "queued". Same state either way. */
export function withQueue(pr: PullRequest): PullRequest {
  return pr.state === "open" && pr.inMergeQueue ? { ...pr, state: "queued" } : pr;
}

/** Every PR in a tree, once each: ready for review first, then drafts, then settled ones, newest first within each. */
export function treePullRequests(tree: readonly PluginSidebarThread[], sources: PullRequestSources): PullRequest[] {
  const byUrl = new Map<string, PullRequest>();
  for (const t of tree) {
    for (const pr of sources.byThread.get(t.id) ?? []) byUrl.set(pr.url, pr);
    // bb's own read is fresher for its environment's PR.
    const env = t.environment?.id ? sources.byEnvironment.get(t.environment.id) : undefined;
    if (env) byUrl.set(env.url, withQueue({ ...byUrl.get(env.url), ...env }));
  }
  return [...byUrl.values()].sort((a, b) => (PR_RANK[a.state] ?? 5) - (PR_RANK[b.state] ?? 5) || b.number - a.number);
}

/**
 * What to re-read when you refresh a tree's PRs: every thread (for the PRs it
 * opened) and each environment once (for bb's PR on its current branch).
 */
export function prRefreshTargets(tree: readonly PluginSidebarThread[]): { threadIds: string[]; environmentIds: string[] } {
  const environmentIds = new Set<string>();
  for (const t of tree) if (t.environment?.id) environmentIds.add(t.environment.id);
  return { threadIds: tree.map((t) => t.id), environmentIds: [...environmentIds] };
}

export function buildInbox(
  threads: readonly PluginSidebarThread[],
  routes: readonly Route[],
  sources: PullRequestSources,
  done: Readonly<Record<string, number>>,
  snoozed: Readonly<Record<string, number>> = {},
  now: number = Date.now(),
): InboxItem[] {
  const children = new Map<string, PluginSidebarThread[]>();
  for (const t of threads) {
    if (!t.parentThreadId) continue;
    const list = children.get(t.parentThreadId) ?? [];
    list.push(t);
    children.set(t.parentThreadId, list);
  }
  const descendantsOf = (id: string): PluginSidebarThread[] => {
    const out: PluginSidebarThread[] = [];
    const stack = [...(children.get(id) ?? [])];
    while (stack.length) {
      const next = stack.pop()!;
      out.push(next);
      stack.push(...(children.get(next.id) ?? []));
    }
    return out;
  };

  const routeByDispatcher = new Map(routes.map((r) => [r.dispatcherThreadId, r]));
  const dispatcherOf = new Map(routes.flatMap((r) => r.workerThreadIds.map((w) => [w, r.dispatcherThreadId] as const)));
  const items: InboxItem[] = [];

  for (const thread of threads) {
    if (thread.parentThreadId) continue;
    const dispatch = routeByDispatcher.get(thread.id);
    // Hidden threads stay out unless they are our dispatchers.
    if (thread.isHidden && !dispatch) continue;

    const descendants = descendantsOf(thread.id);
    const tree = [thread, ...descendants];
    const prs = treePullRequests(tree, sources);
    const pr = prs[0] ?? null;
    if (thread.isArchived) {
      // A dispatcher that handed off is hidden from the Archived section too:
      // it would otherwise repeat the work its workers already stand for. The
      // worker's thread view still links back to it.
      if (dispatch && dispatch.workerThreadIds.length > 0) continue;
      items.push({
        thread,
        descendants,
        group: "archived",
        reason: { kind: "archived" },
        isDispatcher: !!dispatch,
        dispatchedBy: dispatcherOf.get(thread.id) ?? null,
        prs,
        pr,
        sortAt: thread.archivedAt ?? thread.updatedAt,
      });
      continue;
    }
    // Once a dispatcher has started work, its workers stand in for it (it's archived moments later).
    if (dispatch && dispatch.workerThreadIds.length > 0 && !thread.hasPendingInteraction) continue;

    const running = tree.filter(isBusy).length;
    const backgroundCommands = tree.reduce((n, t) => n + t.activity.backgroundCommands, 0);
    // A snooze hides the thread until its time. After that it counts as "woke"
    // until something newer happens to the thread (a reply, a new question).
    const wakeAt = snoozed[thread.id];
    const woke = wakeAt !== undefined && wakeAt <= now && wakeAt >= thread.latestAttentionAt;
    const base = {
      thread,
      descendants,
      isDispatcher: !!dispatch,
      dispatchedBy: dispatcherOf.get(thread.id) ?? null,
      prs,
      pr,
      sortAt: woke ? wakeAt : thread.latestAttentionAt || thread.updatedAt,
    };
    if (wakeAt !== undefined && wakeAt > now) {
      items.push({ ...base, group: "snoozed", reason: { kind: "snoozed", until: wakeAt }, sortAt: wakeAt });
      continue;
    }

    // Marked done, and nothing new has come in since. Only you mark a thread
    // done; a settled PR never does it for you. An unread reply is new since
    // you last looked, whatever closed the item before (bb doesn't always
    // count turns a sub-thread started as attention). The `> 0` guard means
    // reopening (which deletes the entry) always moves the item back.
    const fresh = thread.isUnread;
    const markedAt = done[thread.id] ?? 0;
    const markedDone = !fresh && markedAt > 0 && markedAt >= thread.latestAttentionAt;

    let group: Group;
    let reason: Reason;
    if (thread.hasPendingInteraction) {
      group = "needs-you";
      reason = { kind: "question" };
    } else if (dispatch) {
      // Still deciding, or it stopped without starting anything (usually a question for you).
      if (isBusy(thread)) {
        group = "dispatching";
        reason = { kind: "dispatching" };
      } else if (markedDone) {
        group = "done";
        reason = { kind: "done", pr: null };
      } else {
        group = "needs-you";
        reason = { kind: "dispatcher-replied" };
      }
    } else if (running > 0) {
      // Still working, even with a PR up: don't ask for a review mid-change.
      group = "in-progress";
      reason = { kind: "working", subThreads: descendants.length, running };
    } else if (woke) {
      group = "needs-you";
      reason = { kind: "woke", at: wakeAt };
    } else if (markedDone) {
      group = "done";
      reason = { kind: "done", pr };
    } else if (backgroundCommands > 0) {
      // Idle, but a background command is still running: nothing for you yet.
      group = "in-progress";
      reason = { kind: "background", commands: backgroundCommands };
    } else if (pr?.state === "open") {
      group = "needs-you";
      reason = { kind: "pr-ready", pr, ready: prs.filter((p) => p.state === "open").length };
    } else {
      group = "needs-you";
      reason = { kind: "finished", unread: thread.isUnread };
    }
    items.push({ ...base, group, reason });
  }

  return items.sort((a, b) => b.sortAt - a.sortAt);
}

/** Root-only status for the row glyph. Children's questions belong to their parent, so strip them. */
export function quietDescendants(descendants: readonly PluginSidebarThread[]) {
  return descendants.map((t) => ({ ...t, hasPendingInteraction: false, isUnread: false }));
}

/**
 * How threads lead to one another, for the thread panel: bb's parent and
 * child links, plus a dispatcher "leading to" the threads it started.
 */
export interface Lineage {
  parentOf(threadId: string): string | null;
  childrenOf(threadId: string): readonly string[];
}

export function buildLineage(threads: readonly PluginSidebarThread[], routes: readonly Route[]): Lineage {
  const parent = new Map<string, string>();
  const children = new Map<string, string[]>();
  const link = (from: string, to: string) => {
    parent.set(to, from);
    children.set(from, [...(children.get(from) ?? []), to]);
  };
  const byCreation = [...threads].sort((a, b) => a.createdAt - b.createdAt);
  for (const t of byCreation) if (t.parentThreadId) link(t.parentThreadId, t.id);
  for (const r of routes) for (const w of r.workerThreadIds) if (!parent.has(w)) link(r.dispatcherThreadId, w);
  return {
    parentOf: (id) => parent.get(id) ?? null,
    childrenOf: (id) => children.get(id) ?? [],
  };
}
