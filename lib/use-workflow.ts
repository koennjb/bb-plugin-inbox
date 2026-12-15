// Data hooks for the Inbox page: bb's threads, our plugin state, PRs, and
// the derived inbox. Plus a couple of small UI helpers.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type PluginSidebarThread,
  experimental_useSidebarThreads as useSidebarThreads,
  useRealtime,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import {
  PRS_CHANGED,
  ROUTES_CHANGED,
  type ClosedMap,
  type DispatchInput,
  type DoneMap,
  type SnoozedMap,
  type PinnedMap,
  type Route,
  type SectionNotes,
  type ThreadPullRequest,
  type rpcContract,
} from "./contract";
import { buildInbox, buildLineage, prRefreshTargets, treePullRequests, type Group, type InboxItem } from "./inbox";
import { buildWorkstreams, statusSections, threadRows, workstreamRowKey, type Status, type Workstream, type Workstreams } from "./workstreams";
import { isPinnedItem, pinnedItems, pinWorkstreams } from "./pins";
import { usePullRequests } from "./pull-requests";
import { byWake, nextWake } from "./snooze";

/** The plugin's own state: dispatcher hand-offs, what you've marked done and the workstreams you closed or pinned. */
function useWorkflowState() {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  const [state, setState] = useState<{
    routes: readonly Route[];
    done: DoneMap;
    snoozed: SnoozedMap;
    closed: ClosedMap;
    pinned: PinnedMap;
    notes: SectionNotes;
    dispatcher: { providerId: string; model: string } | null;
  }>({ routes: [], done: {}, snoozed: {}, closed: {}, pinned: {}, notes: {}, dispatcher: null });
  const refetch = useCallback(() => {
    rpc.call("state", null).then(setState, () => {});
  }, [rpc]);
  useEffect(refetch, [refetch]);
  useRealtime(ROUTES_CHANGED, refetch);

  const setDone = useCallback(
    async (threadId: string, done: boolean) => {
      // Optimistic: move the item at once; the realtime refresh confirms it.
      setState((s) => {
        const next = { ...s.done };
        if (done) next[threadId] = Date.now();
        else delete next[threadId];
        const snoozed = { ...s.snoozed };
        if (done) delete snoozed[threadId];
        return { ...s, done: next, snoozed };
      });
      // Done means you've seen it: mark it read, or its unread reply would reopen it at once.
      if (done) void sdk.threads.markRead({ threadId }).catch(() => {});
      await rpc.call("setDone", { threadId, done });
    },
    [rpc, sdk],
  );
  /** Snooze a thread until `until` (epoch ms), or null to drop the snooze. Snoozing reopens a done thread. */
  const setSnoozed = useCallback(
    async (threadId: string, until: number | null) => {
      setState((s) => {
        const snoozed = { ...s.snoozed };
        const done = { ...s.done };
        if (until === null) delete snoozed[threadId];
        else {
          snoozed[threadId] = until;
          delete done[threadId];
        }
        return { ...s, snoozed, done };
      });
      await rpc.call("setSnoozed", { threadId, until });
    },
    [rpc],
  );
  const setClosed = useCallback(
    async (sectionId: string, closed: boolean) => {
      setState((s) => {
        const next = { ...s.closed };
        if (closed) next[sectionId] = Date.now();
        else delete next[sectionId];
        return { ...s, closed: next };
      });
      await rpc.call("setClosed", { sectionId, closed });
    },
    [rpc],
  );
  const setPinned = useCallback(
    async (sectionId: string, pinned: boolean) => {
      setState((s) => {
        const next = { ...s.pinned };
        if (pinned) next[sectionId] = Date.now();
        else delete next[sectionId];
        return { ...s, pinned: next };
      });
      await rpc.call("setPinned", { sectionId, pinned });
    },
    [rpc],
  );
  const forgetWorkstream = useCallback(
    async (sectionId: string) => {
      setState((s) => {
        const closed = { ...s.closed };
        const pinned = { ...s.pinned };
        const notes = { ...s.notes };
        delete closed[sectionId];
        delete pinned[sectionId];
        delete notes[sectionId];
        return { ...s, closed, pinned, notes };
      });
      await rpc.call("forgetWorkstream", { sectionId });
    },
    [rpc],
  );
  const dispatch = useCallback(
    async (input: DispatchInput) => (await rpc.call("dispatch", input)).threadId,
    [rpc],
  );
  return { ...state, setDone, setSnoozed, setClosed, setPinned, forgetWorkstream, dispatch };
}

/** How often open PRs are re-read, so reviews and merges show up without a new turn. */
const PR_POLL_MS = 60_000;
/** The server answers for at most this many threads per call. */
const MAX_PR_THREADS = 300;

/**
 * Every PR each thread opened, read by our server from the thread's own
 * events (bb's PR plugin only knows each environment's current branch).
 */
function useThreadPullRequests(threadIds: readonly string[]): ReadonlyMap<string, readonly ThreadPullRequest[]> {
  const rpc = useRpc<typeof rpcContract>();
  const [byThread, setByThread] = useState<ReadonlyMap<string, readonly ThreadPullRequest[]>>(() => new Map());
  // A stable key, so new thread objects with the same ids don't refetch.
  const key = threadIds.slice(0, MAX_PR_THREADS).join(",");
  const refetch = useCallback(() => {
    if (!key) return;
    rpc.call("pullRequests", { threadIds: key.split(",") }).then(
      (data) => setByThread(new Map(Object.entries(data))),
      () => {},
    );
  }, [rpc, key]);
  useEffect(() => {
    refetch();
    const id = window.setInterval(refetch, PR_POLL_MS);
    return () => window.clearInterval(id);
  }, [refetch]);
  useRealtime(PRS_CHANGED, refetch);
  return byThread;
}

/**
 * Re-read a thread tree's PRs on GitHub now, past the caches above and bb's.
 * Resolves once they're current; open views update through PRS_CHANGED and
 * bb's own PR query.
 */
export function useRefreshPullRequests() {
  const rpc = useRpc<typeof rpcContract>();
  return useCallback(
    (tree: readonly PluginSidebarThread[]) => rpc.call("refreshPullRequests", prRefreshTargets(tree.slice(0, MAX_PR_THREADS))),
    [rpc],
  );
}

/** A refresh with its own in-progress flag, for a button. */
export function useRefreshButton(tree: readonly PluginSidebarThread[]) {
  const refresh = useRefreshPullRequests();
  const [refreshing, setRefreshing] = useState(false);
  const run = useCallback(() => {
    setRefreshing(true);
    refresh(tree).then(
      () => setRefreshing(false),
      () => setRefreshing(false),
    );
  }, [refresh, tree]);
  return { refreshing, refresh: run };
}

const MODEL_POLL_MS = 60_000;
const MAX_MODEL_THREADS = 200;

/** "fireworks-ai/accounts/fireworks/models/deepseek-v4p1-flash" → "deepseek-v4p1-flash". */
export const modelLabel = (model: string) => model.split("/").pop() ?? model;

/**
 * The model each thread runs on now. Read from the thread's execution options
 * rather than stored, since a thread's model can change between turns.
 */
export function useThreadModels(threadIds: readonly string[]): ReadonlyMap<string, string> {
  const rpc = useRpc<typeof rpcContract>();
  const [models, setModels] = useState<ReadonlyMap<string, string>>(() => new Map());
  const key = threadIds.slice(0, MAX_MODEL_THREADS).join(",");
  const refetch = useCallback(() => {
    if (!key) return;
    rpc.call("models", { threadIds: key.split(",") }).then(
      (data) => setModels(new Map(Object.entries(data))),
      () => {},
    );
  }, [rpc, key]);
  useEffect(() => {
    refetch();
    const id = window.setInterval(refetch, MODEL_POLL_MS);
    return () => window.clearInterval(id);
  }, [refetch]);
  return models;
}

const LIFECYCLES = { experimental_lifecycles: ["active", "archived"] } as const;

export function useInbox() {
  // Archived threads too: they fill the Archived section, a page at a time.
  const { threads, projects, sections, status, experimental_archived: archived } = useSidebarThreads(LIFECYCLES);
  const { routes, done, snoozed, closed, pinned, notes, dispatcher, setDone, setSnoozed, setClosed, setPinned, forgetWorkstream, dispatch } = useWorkflowState();
  const sdk = useSdk();
  // The model id's last segment reads well enough ("deepseek-v4p1-flash", "claude-haiku-5-5").
  const dispatcherLabel = dispatcher ? modelLabel(dispatcher.model) : null;
  const environmentIds = useMemo(() => {
    const ids = new Set<string>();
    for (const t of threads) if (t.environment?.id && !t.isArchived) ids.add(t.environment.id);
    return [...ids];
  }, [threads]);
  // Threads that still change: everything not archived. Archived items keep bb's per-branch PR.
  const liveThreadIds = useMemo(
    () => threads.filter((t) => !t.isArchived).sort((a, b) => b.updatedAt - a.updatedAt).map((t) => t.id),
    [threads],
  );
  const byEnvironment = usePullRequests(environmentIds);
  const byThread = useThreadPullRequests(liveThreadIds);
  const wakeClock = useWakeClock(snoozed);
  const items = useMemo(
    () => buildInbox(threads, routes, { byEnvironment, byThread }, done, snoozed, wakeClock),
    [threads, routes, byEnvironment, byThread, done, snoozed, wakeClock],
  );
  /** PRs one thread opened (its own, not its sub-threads'), for viewing a sub-thread. */
  const pullRequestsOf = useCallback(
    (threadId: string) => {
      const thread = threads.find((t) => t.id === threadId);
      return thread ? treePullRequests([thread], { byEnvironment, byThread }) : [];
    },
    [threads, byEnvironment, byThread],
  );
  const projectName = useMemo(
    () => new Map(projects.map((p) => [p.id, p.isPersonal ? "Personal" : p.name])),
    [projects],
  );
  const threadById = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads]);
  const lineage = useMemo(() => buildLineage(threads, routes), [threads, routes]);
  const archivedMore = archived?.hasNextPage
    ? { loading: archived.isFetchingNextPage, load: () => void archived.fetchNextPage() }
    : null;
  const projectOptions = useMemo(
    () => projects.map((p) => ({ id: p.id, name: p.isPersonal ? "Personal" : p.name })),
    [projects],
  );
  const workstreams = useMemo(() => buildWorkstreams(items, sections, closed, notes, pinned), [items, sections, closed, notes, pinned]);
  /** Open workstreams first, for pickers. */
  const workstreamOptions = useMemo(
    () => workstreams.open.concat(workstreams.closed).map((w) => ({ id: w.section.id, name: w.section.name })),
    [workstreams],
  );
  const createWorkstream = useCallback(async (name: string) => (await sdk.threadSections.create({ name })).id, [sdk]);
  const renameWorkstream = useCallback(
    async (id: string, name: string) => void (await sdk.threadSections.update({ id, name })),
    [sdk],
  );
  /** Deletes the section for good: its threads become unfiled. Then drops our own closed mark, pin and notes for it. */
  const deleteWorkstream = useCallback(
    async (id: string) => {
      await sdk.threadSections.delete({ id });
      await forgetWorkstream(id).catch(() => {});
    },
    [sdk, forgetWorkstream],
  );
  return {
    renameWorkstream,
    deleteWorkstream,
    workstreams,
    workstreamOptions,
    createWorkstream,
    setClosed,
    setPinned,
    items,
    routes,
    projectOptions,
    threadById,
    lineage,
    archivedMore,
    pullRequestsOf,
    setDone,
    setSnoozed,
    dispatch,
    dispatcherLabel,
    dispatcherModel: dispatcher,
    projectName,
    loading: status === "loading",
  };
}

/**
 * Just what the Threads panel needs: every thread (active and archived), how
 * they lead to one another, and which are dispatchers. Light enough to run in
 * bb's side panel, where the page's own state isn't available.
 */
export function useThreadFamily() {
  const { threads } = useSidebarThreads(LIFECYCLES);
  const { routes } = useWorkflowState();
  const threadById = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads]);
  const lineage = useMemo(() => buildLineage(threads, routes), [threads, routes]);
  const dispatcherIds = useMemo(() => new Set(routes.map((r) => r.dispatcherThreadId)), [routes]);
  return { threadById, lineage, dispatcherIds };
}

/** Text an item can be found by: title, project, branch and PR number. */
export function searchText(item: InboxItem, projectName: ReadonlyMap<string, string>): string {
  const pr = item.prs.map((p) => `#${p.number} ${p.title}`).join(" ");
  return [
    item.thread.displayTitle,
    projectName.get(item.thread.projectId),
    item.thread.environment?.branchName,
    pr,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function relativeTime(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  return d < 7 ? `${d}d` : new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Re-render once a minute so relative times stay honest. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

/** The longest a timer can wait (setTimeout overflows past this). */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * The current time, moved on exactly when the next snooze wakes (and when the
 * tab comes back, since timers stall while a laptop sleeps), so a woken thread
 * returns to the inbox without waiting for anything else to re-render it.
 */
function useWakeClock(snoozed: SnoozedMap): number {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const next = nextWake(snoozed, clock);
    if (next === null) return;
    const id = window.setTimeout(() => setClock(Date.now()), Math.min(next - Date.now(), MAX_TIMER_MS) + 50);
    return () => window.clearTimeout(id);
  }, [snoozed, clock]);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && setClock(Date.now());
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  return clock;
}

/** useState that survives reloads, for layout preferences. */
export function usePersistentState<T>(key: string, initial: T): [T, (value: T | ((prev: T) => T)) => void] {
  const storageKey = `bb-workflow:${key}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(value));
  }, [storageKey, value]);
  return [value, setValue];
}

/** Keyboard shortcuts shouldn't fire while you type. */
export function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']");
}

/** Section order below the Dispatching strip, as the inbox draws them. */
const SECTION_ORDER: readonly Group[] = ["needs-you", "in-progress", "done", "snoozed", "archived"];
const STATUS_ORDER: readonly Status[] = ["needs-you", "in-progress", "done"];

/** How the inbox is laid out: by what each thread needs, or by workstream. */
export type InboxLayout = "status" | "workstreams";

/** The workstream view after search and the project filter: workstreams with nothing left to show drop out. */
export interface VisibleWorkstreams {
  open: Workstream[];
  closed: Workstream[];
  loose: InboxItem[];
}

/**
 * The inbox list's own state: layout, search, project filter and collapsed
 * sections (remembered), and the rows they leave, in on-screen order for J/K.
 * Rows are keyed by thread id, or `ws/<sectionId>` for a workstream's row.
 * The page and the sidebar inbox each hold one.
 */
export function useInboxList(items: readonly InboxItem[], projectName: ReadonlyMap<string, string>, workstreams: Workstreams) {
  const [layout, setLayout] = usePersistentState<InboxLayout>("layout", "status");
  const [closedOpen, setClosedOpen] = usePersistentState("closed-open", false);
  const [storedCollapsed, setCollapsedGroups] = usePersistentState<Group[]>("collapsed-groups", []);
  // Archived starts collapsed, so it has its own flag (opening it is the exception).
  const [archivedOpen, setArchivedOpen] = usePersistentState("archived-open", false);
  // So does Snoozed: it is for finding things, not for scanning.
  const [snoozedOpen, setSnoozedOpen] = usePersistentState("snoozed-open", false);
  const collapsedGroups = useMemo(
    () => [...storedCollapsed, ...(archivedOpen ? [] : ["archived" as const]), ...(snoozedOpen ? [] : ["snoozed" as const])],
    [storedCollapsed, archivedOpen, snoozedOpen],
  );
  const [projectFilter, setProjectFilter] = usePersistentState<string | null>("project-filter", null);
  const [query, setQuery] = useState("");

  // A remembered filter for a project that no longer has items shouldn't hide everything.
  const activeProject = projectFilter && items.some((i) => i.thread.projectId === projectFilter) ? projectFilter : null;
  const visible = useMemo(() => {
    const scoped = activeProject ? items.filter((i) => i.thread.projectId === activeProject) : items;
    const q = query.trim().toLowerCase();
    if (!q) return scoped;
    const terms = q.split(/\s+/);
    return scoped.filter((item) => {
      const text = searchText(item, projectName);
      return terms.every((t) => text.includes(t));
    });
  }, [items, query, projectName, activeProject]);

  // Workstreams keep their status (settled, closed) from every item; search and the filter only hide rows.
  const visibleWorkstreams = useMemo<VisibleWorkstreams>(() => {
    const shown = new Set(visible);
    const filtering = query.trim().length > 0 || activeProject !== null;
    const scope = (list: readonly Workstream[]) =>
      list
        .map((w) => ({ ...w, items: w.items.filter((i) => shown.has(i)) }))
        .filter((w) => !filtering || w.items.length > 0);
    return {
      open: scope(workstreams.open),
      closed: filtering ? [] : workstreams.closed,
      loose: workstreams.loose.filter((i) => shown.has(i)),
    };
  }, [visible, workstreams, query, activeProject]);
  // Pinned rows lead the inbox in either layout and leave their usual place.
  const pinning = useMemo(() => {
    if (layout === "workstreams") return pinWorkstreams(visibleWorkstreams.open, visibleWorkstreams.loose);
    return { pinned: threadRows(pinnedItems(visible)), open: visibleWorkstreams.open, loose: visibleWorkstreams.loose };
  }, [layout, visible, visibleWorkstreams]);
  const workstreamSections = useMemo(() => statusSections(pinning.open, pinning.loose), [pinning]);
  const [pinnedCollapsed, setPinnedCollapsed] = usePersistentState("pinned-collapsed", false);
  const pinnedKeys = useMemo(
    () => pinning.pinned.map((row) => (row.kind === "workstream" ? workstreamRowKey(row.workstream) : row.item.thread.id)),
    [pinning],
  );

  // Keyboard order follows what's on screen: section order, collapsed sections skipped.
  const ordered = useMemo(() => {
    const searching = query.trim().length > 0;
    const dispatching = visible.filter((i) => i.group === "dispatching").map((i) => i.thread.id);
    const pinned = !searching && pinnedCollapsed ? [] : pinnedKeys;
    if (layout === "workstreams") {
      return pinned.concat(
        dispatching,
        STATUS_ORDER.flatMap((g) =>
          !searching && collapsedGroups.includes(g)
            ? []
            : workstreamSections[g].map((row) =>
                row.kind === "workstream" ? workstreamRowKey(row.workstream) : row.item.thread.id,
              ),
        ),
        !searching && collapsedGroups.includes("snoozed") ? [] : byWake(visible.filter((i) => i.group === "snoozed")).map((i) => i.thread.id),
      );
    }
    return pinned.concat(
      dispatching,
      SECTION_ORDER.flatMap((g) =>
        !searching && collapsedGroups.includes(g)
          ? []
          : (g === "snoozed" ? byWake(visible.filter((i) => i.group === g)) : visible.filter((i) => i.group === g && !isPinnedItem(i))).map(
              (i) => i.thread.id,
            ),
      ),
    );
  }, [visible, collapsedGroups, query, layout, workstreamSections, pinnedKeys, pinnedCollapsed]);

  const toggleClosed = useCallback(() => setClosedOpen((open) => !open), [setClosedOpen]);

  const toggleGroup = useCallback(
    (group: Group) =>
      group === "archived"
        ? setArchivedOpen((open) => !open)
        : group === "snoozed"
          ? setSnoozedOpen((open) => !open)
          : setCollapsedGroups((prev) => (prev.includes(group) ? prev.filter((g) => g !== group) : [...prev, group])),
    [setCollapsedGroups, setArchivedOpen, setSnoozedOpen],
  );

  return {
    query,
    setQuery,
    activeProject,
    setProjectFilter,
    collapsedGroups,
    toggleGroup,
    visible,
    ordered,
    layout,
    setLayout,
    workstreamSections,
    pinned: pinning.pinned,
    pinnedCollapsed,
    togglePinned: () => setPinnedCollapsed((collapsed) => !collapsed),
    closedWorkstreams: visibleWorkstreams.closed,
    closedOpen,
    toggleClosed,
  };
}

/** The inbox pane's workstream props, the same wherever the pane is drawn. */
export function workstreamPaneProps(inbox: ReturnType<typeof useInbox>, list: ReturnType<typeof useInboxList>) {
  return {
    layout: list.layout,
    onLayoutChange: list.setLayout,
    workstreamSections: list.workstreamSections,
    pinned: list.pinned,
    pinnedCollapsed: list.pinnedCollapsed,
    onTogglePinned: list.togglePinned,
    onSetPinned: (sectionId: string, pinned: boolean) => void inbox.setPinned(sectionId, pinned),
    onRenameWorkstream: inbox.renameWorkstream,
    onDeleteWorkstream: inbox.deleteWorkstream,
    closedWorkstreams: list.closedWorkstreams,
    workstreamOptions: inbox.workstreamOptions,
    closedOpen: list.closedOpen,
    onToggleClosed: list.toggleClosed,
    onSetClosed: (sectionId: string, closed: boolean) => void inbox.setClosed(sectionId, closed),
    onCreateWorkstream: inbox.createWorkstream,
  };
}
