// The Inbox page: an inbox for delegated work.
//
// Left: the inbox (resizable, hideable), in three sections: Needs you, In
// progress and Done. Right: either the compose view ("What needs doing?"),
// which hands your words to a dispatcher agent, or the selected item: its
// header and bb's own live chat, where you answer questions and approvals
// natively. Opening a workstream adds a column (resizable) between the two
// (…/inbox/ws/<sectionId>[/<threadId>]): its threads by status, beside
// whatever the main pane shows, until you close it. Everything comes from
// bb's thread state (lib/inbox.ts).
//
// Shortcuts are bb commands (lib/commands.ts): ⌘⌥N new task, ⌘⌥E mark done,
// ⌘⌥J/K next or previous item, ⌘⌥B hide or show the inbox, ⌘⌥F search. They're in bb's command palette and
// rebindable in its settings. In the list, J/K or ↑/↓ move; Esc closes a thread (never the column).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { definePluginApp, useBbNavigate, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";
import { useIsCompactViewport } from "@/components/ui/hooks/use-compact-viewport";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { registerWorkflowCommands, useWorkflowCommands } from "@/lib/commands";
import { registerWorkflowIcons } from "@/lib/icons";
import { DispatcherSettings, SidebarInboxSettings } from "@/components/workflow/settings";
import { ThreadPanel } from "@/components/workflow/thread-panel";
import { THREADS_TAB } from "@/lib/panel";
import type { Group, InboxItem } from "@/lib/inbox";
import { isTyping, useInbox, useRefreshPullRequests, useInboxList, useNow, usePersistentState, workstreamPaneProps } from "@/lib/use-workflow";
import { ComposeView } from "@/components/workflow/compose";
import { Detail } from "@/components/workflow/detail";
import { SidebarInbox } from "@/components/workflow/sidebar-inbox";
import { BoardPage } from "@/components/workflow/board";
import { WorkstreamColumn } from "@/components/workflow/workstream-column";
import { COMPOSE, LIST, pagePath, parsePage, parseView, viewKey, workstreamIdOfKey, workstreamKey } from "@/lib/view";
import { sidebarInbox, useSidebarInbox } from "@/lib/sidebar-inbox";
import { GROUPS, InboxPane } from "@/components/workflow/inbox";

const PANEL_PATH = "inbox";
const INBOX_WIDTH = { min: 300, default: 400, max: 720 };
const COLUMN_WIDTH = { min: 260, default: 340, max: 560 };

type WidthLimits = { min: number; default: number; max: number };

/** A drag handle on the right edge of a pane (the inbox or the workstream column). Double-click resets it. */
function ResizeHandle({
  width,
  onWidth,
  limits,
  label,
}: {
  width: number;
  onWidth: (width: number) => void;
  limits: WidthLimits;
  label: string;
}) {
  const [dragging, setDragging] = useState(false);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    setDragging(true);
    const move = (e: PointerEvent) =>
      onWidth(Math.min(limits.max, Math.max(limits.min, startWidth + e.clientX - startX)));
    const up = () => {
      setDragging(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={() => onWidth(limits.default)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") onWidth(Math.max(limits.min, width - 24));
        if (event.key === "ArrowRight") onWidth(Math.min(limits.max, width + 24));
      }}
      className="group/handle relative z-20 -mx-1 w-2 shrink-0 cursor-col-resize focus-visible:outline-none"
    >
      <span
        className={cn(
          "absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-[var(--border-seam)] transition-[background-color,width] duration-150",
          "group-hover/handle:w-0.5 group-hover/handle:bg-[var(--input)] group-focus-visible/handle:w-0.5 group-focus-visible/handle:bg-ring",
          dragging && "w-0.5 bg-ring",
        )}
      />
    </div>
  );
}

/** The native side-panel tab: the Threads panel for whatever thread the page shows. */
function ThreadsTab({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const view = parseView(subPath);
  const threadId = view.kind === "thread" ? view.threadId : null;
  if (!threadId) return <p className="p-4 text-sm text-muted-foreground">Open a thread to see its family.</p>;
  return <ThreadPanel threadId={threadId} onOpen={(id) => navigate.toPluginPanel(PANEL_PATH, { subPath: id })} />;
}

function WorkflowPage({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const now = useNow();
  // Phones get one screen at a time: the inbox, a thread, or New task.
  const compact = useIsCompactViewport();
  const inbox = useInbox();
  const { items, routes, threadById, lineage, archivedMore, pullRequestsOf, setDone, setSnoozed, dispatch, dispatcherLabel, dispatcherModel, projectName, projectOptions, workstreamOptions, loading } =
    inbox;

  const [inboxWidth, setInboxWidth] = usePersistentState("inbox-width", INBOX_WIDTH.default);
  const [inboxOpenSetting, setInboxOpen] = usePersistentState("inbox-open", true);
  const [columnWidth, setColumnWidth] = usePersistentState("workstream-width", COLUMN_WIDTH.default);
  // While the sidebar inbox is on screen, it is the inbox: no second column here.
  const sidebarInboxShown = useSidebarInbox().mounted > 0;
  const inboxOpen = inboxOpenSetting && !sidebarInboxShown;
  // Search, project filter and collapsed sections, shared with the sidebar inbox.
  const list = useInboxList(items, projectName, inbox.workstreams);
  const { query, setQuery, activeProject, setProjectFilter, collapsedGroups, toggleGroup, visible, ordered } = list;
  const workstreamProps = workstreamPaneProps(inbox, list);
  const [composeFocus, setComposeFocus] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Tell the sidebar inbox what's open here, so it can highlight it.
  useEffect(() => {
    const page = parsePage(subPath);
    sidebarInbox.setView(pagePath(page.workstreamId, viewKey(page.view)));
    return () => sidebarInbox.setView("");
  }, [subPath]);

  // Selection lives in the URL (…/inbox/<threadId>); …/inbox/new is the compose view.
  // …/inbox/ws/<sectionId>[/<main>] adds a workstream's column beside either.
  const { view, workstreamId } = parsePage(subPath);
  const mainKey = viewKey(view);
  const urlKey = pagePath(workstreamId, mainKey);
  const viewId = view.kind === "thread" ? view.threadId : "";
  const workstreamView = workstreamId
    ? (inbox.workstreams.open.find((w) => w.section.id === workstreamId) ??
      inbox.workstreams.closed.find((w) => w.section.id === workstreamId) ??
      null)
    : null;
  // The column shows while its workstream loads; a workstream that's gone has none.
  const columnShown = !!workstreamId && (!!workstreamView || loading);
  const workstreamClosed = !!workstreamId && inbox.workstreams.closed.some((w) => w.section.id === workstreamId);
  // Any thread can be open: an inbox item, one of its sub-threads, or a
  // dispatcher. `selected` is the inbox item it belongs to, which the inbox
  // highlights; an archived one shows without opening the Archived section.
  const selected = viewId
    ? (items.find((i) => i.thread.id === viewId) ??
      items.find((i) => i.descendants.some((d) => d.id === viewId)) ??
      null)
    : null;
  // Where ⌘⌥J/K and J/K step from: the open thread's row, else the open workstream's.
  const selectedKey = selected?.thread.id ?? (workstreamId ? workstreamKey(workstreamId) : null);
  // Opening an item or the compose view adds a history entry, so bb's back and
  // forward walk them like native threads. Automatic moves (following a
  // dispatcher, restoring where you were) replace the current entry instead.
  // The workstream column stays through all of them, until you close it.
  const go = useCallback(
    (column: string | null, main: string, options?: { replace?: boolean }) =>
      navigate.toPluginPanel(PANEL_PATH, { subPath: pagePath(column, main), replace: options?.replace ?? false }),
    [navigate],
  );
  const select = useCallback(
    (threadId: string, options?: { replace?: boolean }) => go(workstreamId, threadId, options),
    [go, workstreamId],
  );
  // Opening a workstream leaves the main pane alone; on a phone it is its own screen.
  const openWorkstream = useCallback(
    (sectionId: string, options?: { replace?: boolean }) => go(sectionId, compact ? "" : mainKey, options),
    [go, compact, mainKey],
  );
  const closeWorkstream = useCallback(() => go(null, mainKey), [go, mainKey]);
  const compose = useCallback(() => {
    go(compact ? null : workstreamId, COMPOSE);
    setComposeFocus((n) => n + 1);
  }, [go, compact, workstreamId]);
  const toList = useCallback(() => navigate.toPluginPanel(PANEL_PATH, { subPath: LIST }), [navigate]);
  // The workstream the open thread belongs to, for its chip.
  const threadSectionId = selected?.thread.sectionId ?? threadById.get(viewId)?.sectionId;
  const threadWorkstream = (() => {
    const option = workstreamOptions.find((w) => w.id === threadSectionId);
    return option ? { id: option.id, name: option.name } : null;
  })();

  // A workstream that's gone (deleted, or a stale link) has no column.
  useEffect(() => {
    if (workstreamId && !loading && !workstreamView) go(null, compact ? LIST : mainKey, { replace: true });
  }, [workstreamId, loading, workstreamView]); // eslint-disable-line react-hooks/exhaustive-deps

  // bb opens the panel at its bare root when you come back from another rail
  // item. Treat that as "where was I?" and restore the last view, replacing
  // the entry. An explicit New task lives at …/inbox/new, so it sticks.
  const [lastOpen, setLastOpen] = usePersistentState<string>("last-open", COMPOSE);
  // On a phone, start from the inbox instead.
  useEffect(() => {
    if (urlKey === LIST) return;
    if (urlKey) setLastOpen(urlKey);
    else select(compact ? LIST : lastOpen, { replace: true });
  }, [urlKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Marking done or snoozing moves on to the next thing that needs you, like an email inbox.
  const moveOn = useCallback(
    (item: InboxItem) => {
      if (item.thread.id !== selected?.thread.id) return;
      if (compact) return toList();
      const queue = items.filter((i) => i.group === "needs-you");
      const at = queue.findIndex((i) => i.thread.id === item.thread.id);
      const next = queue[at + 1] ?? queue[at - 1];
      if (next) select(next.thread.id);
      else compose();
    },
    [items, selected, select, compose, compact, toList],
  );
  const markDone = useCallback(
    async (item: InboxItem, done: boolean) => {
      if (done) moveOn(item);
      await setDone(item.thread.id, done);
    },
    [moveOn, setDone],
  );
  // Waking a thread keeps you where you are: it lands in Needs you.
  const snooze = useCallback(
    async (item: InboxItem, until: number | null) => {
      if (until !== null && until > Date.now()) moveOn(item);
      await setSnoozed(item.thread.id, until);
    },
    [moveOn, setSnoozed],
  );



  // Step through the inbox in on-screen order. From the keyboard inside the
  // list, focus follows; from the ⌘⌥J/K commands, focus stays where it was
  // (say, a composer) and the row just scrolls into view.
  const move = (step: 1 | -1, { focus = true }: { focus?: boolean } = {}) => {
    const at = ordered.findIndex((id) => id === selectedKey);
    const next = ordered[at === -1 ? (step === 1 ? 0 : ordered.length - 1) : Math.min(ordered.length - 1, Math.max(0, at + step))];
    if (!next || next === selectedKey) return;
    const sectionId = workstreamIdOfKey(next);
    if (sectionId) openWorkstream(sectionId, { replace: true });
    else select(next, { replace: true });
    const row = listRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(next)}"]`);
    if (focus) row?.focus();
    else row?.scrollIntoView({ block: "nearest" });
  };

  const focusSearch = () => {
    setInboxOpen(true);
    requestAnimationFrame(() => searchRef.current?.focus());
  };

  const refreshPrs = useRefreshPullRequests();
  useWorkflowCommands({
    "new-task": compose,
    "mark-done": () => {
      if (selected?.group === "needs-you") void markDone(selected, true);
    },
    "toggle-inbox": () => setInboxOpen((v) => !v),
    search: focusSearch,
    close: compose,
    next: () => move(1, { focus: false }),
    previous: () => move(-1, { focus: false }),
    "refresh-prs": () => {
      if (selected) void refreshPrs([selected.thread, ...selected.descendants]).catch(() => {});
    },
  });

  // Only what has to be local: moving through the list while it has focus, and Esc.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
    if (event.key === "Escape" && viewId) {
      event.preventDefault();
      compose();
      return;
    }
    if (!listRef.current?.contains(event.target as Node)) return;
    if (event.key === "j" || event.key === "ArrowDown") move(1);
    else if (event.key === "k" || event.key === "ArrowUp") move(-1);
    else return;
    event.preventDefault();
  };

  if (compact) {
    // A workstream with no thread open is its own screen.
    const showColumn = !!workstreamId && view.kind === "compose";
    const showList = !showColumn && (view.kind === "list" || view.kind === "none");
    return (
      <div className="h-full min-h-0 bg-[var(--surface-recessed-soft-solid)]">
        {showList ? (
          <InboxPane
            ref={listRef}
            items={visible}
            allItems={items}
            projectFilter={activeProject}
            onProjectFilterChange={setProjectFilter}
            query={query}
            onQueryChange={setQuery}
            searchRef={searchRef}
            selectedId={null}
            onOpenWorkstream={openWorkstream}
            projectName={projectName}
            now={now}
            collapsedGroups={collapsedGroups}
            onToggleGroup={toggleGroup}
            onSelect={select}
            onSetDone={markDone}
            onSnooze={(item, until) => void snooze(item, until)}
            onCompose={compose}
            composing={false}
            loading={loading}
            archivedMore={archivedMore}
            {...workstreamProps}
          />
        ) : viewId ? (
          <div className="h-full bg-background">
            <Detail
              key={viewId}
              threadId={viewId}
              item={selected}
              threadById={threadById}
              lineage={lineage}
              routes={routes}
              projectName={projectName}
              pullRequestsOf={pullRequestsOf}
              dispatcherLabel={dispatcherLabel}
              inboxHidden={false}
              onShowInbox={toList}
              onSetDone={(item, done) => void markDone(item, done)}
              onSnooze={(item, until) => void snooze(item, until)}
              onOpen={select}
              onClose={toList}
              onBack={workstreamId ? () => go(workstreamId, "") : toList}
              workstream={threadWorkstream}
              onOpenWorkstream={openWorkstream}
            />
          </div>
        ) : showColumn ? (
          <div className="h-full bg-background">
            <WorkstreamColumn
              workstream={workstreamView}
              closed={workstreamClosed}
              selectedId={null}
              now={now}
              projectName={projectName}
              collapsedGroups={collapsedGroups}
              onToggleGroup={toggleGroup}
              inboxHidden={false}
              onShowInbox={toList}
              onSelect={select}
              onSetDone={markDone}
            onSnooze={(item, until) => void snooze(item, until)}
              onSetClosed={(id, closed) => void inbox.setClosed(id, closed)}
              onRename={inbox.renameWorkstream}
              onDelete={inbox.deleteWorkstream}
              onClose={toList}
              onBack={toList}
            />
          </div>
        ) : (
          <div className="flex h-full flex-col bg-background">
            <div className="px-3 pt-2">
              <Button variant="ghost" size="sm" onClick={toList} className="h-9 gap-1 px-2">
                <Icon name="ChevronLeft" className="size-5" />
                Inbox
              </Button>
            </div>
            <div className="min-h-0 flex-1">
              <ComposeView
                onDispatch={dispatch}
                projectName={projectName}
                projectOptions={projectOptions}
                workstreamOptions={workstreamOptions}
                routes={routes}
                threadById={threadById}
                now={now}
                onOpen={select}
                focusRequest={composeFocus}
                dispatcherLabel={dispatcherLabel}
                dispatcherModel={dispatcherModel}
              />
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0" onKeyDown={onKeyDown}>
      {inboxOpen ? (
        <>
          <aside
            style={{ width: inboxWidth }}
            className="shrink-0 bg-[var(--surface-recessed-soft-solid)]"
            aria-label="Inbox"
          >
            <InboxPane
              ref={listRef}
              items={visible}
              allItems={items}
              projectFilter={activeProject}
              onProjectFilterChange={setProjectFilter}
              query={query}
              onQueryChange={setQuery}
              searchRef={searchRef}
              selectedId={selected?.thread.id ?? null}
              openWorkstreamId={workstreamId}
              onOpenWorkstream={openWorkstream}
              projectName={projectName}
              now={now}
              collapsedGroups={collapsedGroups}
              onToggleGroup={toggleGroup}
              onSelect={select}
              onSetDone={markDone}
            onSnooze={(item, until) => void snooze(item, until)}
              onCompose={compose}
              composing={!viewId}
              onCollapse={() => setInboxOpen(false)}
              loading={loading}
              archivedMore={archivedMore}
              {...workstreamProps}
            />
          </aside>
          <ResizeHandle width={inboxWidth} onWidth={setInboxWidth} limits={INBOX_WIDTH} label="Resize inbox" />
        </>
      ) : null}
      {columnShown ? (
        <>
          <aside
            style={{ width: columnWidth }}
            className="shrink-0 bg-[var(--surface-recessed-soft-solid)]"
            aria-label="Workstream"
          >
            <WorkstreamColumn
              workstream={workstreamView}
              closed={workstreamClosed}
              selectedId={selected?.thread.id ?? null}
              now={now}
              projectName={projectName}
              collapsedGroups={collapsedGroups}
              onToggleGroup={toggleGroup}
              inboxHidden={!inboxOpen && !sidebarInboxShown}
              onShowInbox={() => setInboxOpen(true)}
              onSelect={select}
              onSetDone={markDone}
            onSnooze={(item, until) => void snooze(item, until)}
              onSetClosed={(id, closed) => void inbox.setClosed(id, closed)}
              onRename={inbox.renameWorkstream}
              onDelete={inbox.deleteWorkstream}
              onClose={closeWorkstream}
            />
          </aside>
          <ResizeHandle width={columnWidth} onWidth={setColumnWidth} limits={COLUMN_WIDTH} label="Resize workstream" />
        </>
      ) : null}
      <main className="min-w-0 flex-1">
        {viewId ? (
          <Detail
            key={viewId}
            threadId={viewId}
            item={selected}
            threadById={threadById}
            lineage={lineage}
            routes={routes}
            projectName={projectName}
            pullRequestsOf={pullRequestsOf}
            dispatcherLabel={dispatcherLabel}
            inboxHidden={!inboxOpen && !columnShown}
            onShowInbox={() => setInboxOpen(true)}
            onSetDone={(item, done) => void markDone(item, done)}
              onSnooze={(item, until) => void snooze(item, until)}
            onOpen={select}
            onClose={compose}
            workstream={threadWorkstream}
            onOpenWorkstream={openWorkstream}
          />
        ) : (
          <div className="relative h-full">
            {!inboxOpen && !sidebarInboxShown && !columnShown ? (
              <button
                type="button"
                onClick={() => setInboxOpen(true)}
                className="absolute left-4 top-4 z-10 cursor-pointer rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground"
              >
                Show inbox
              </button>
            ) : null}
            <ComposeView
              onDispatch={dispatch}
              projectName={projectName}
              projectOptions={projectOptions}
              workstreamOptions={workstreamOptions}
              routes={routes}
              threadById={threadById}
              now={now}
              onOpen={select}
              focusRequest={composeFocus}
              dispatcherLabel={dispatcherLabel}
              dispatcherModel={dispatcherModel}
            />
          </div>
        )}
      </main>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({ id: "inbox", title: "Inbox", icon: "ListTodo", path: PANEL_PATH, component: WorkflowPage });
  // The same inbox as a kanban board: Needs you / Working / Done, one card per workstream.
  app.slots.navPanel({ id: "board", title: "Board", icon: "Columns2", path: "board", component: BoardPage });
  // Experiment: the inbox as bb's sidebar thread list. bb uses it in place of
  // its own list while this plugin is enabled; switch back under Settings →
  // Appearance → Sidebar, or delete this registration.
  app.slots.experimental_threadList({
    id: "inbox",
    title: "Inbox",
    description: "Your inbox in place of the thread list: what needs you, what's running, what's done.",
    component: SidebarInbox,
  });
  app.slots.settingsSection({
    id: "dispatcher",
    title: "Dispatcher",
    description: "The agent that routes each new task to the right project and model.",
    component: DispatcherSettings,
  });
  app.slots.settingsSection({
    id: "sidebar-inbox",
    title: "Sidebar inbox",
    description: "The inbox in place of bb's sidebar thread list (Settings → Appearance → Sidebar).",
    component: SidebarInboxSettings,
  });
  // The Threads panel lives in bb's own side panel on this page (resizable,
  // closable, next to bb's other tabs). It reads the open thread from the
  // page's sub-path, so it follows whatever the page shows.
  app.slots.experimental_tab({
    id: THREADS_TAB.id,
    title: "Threads",
    tooltip: "The open thread's dispatcher, parents and sub-threads",
    icon: "inbox/tree",
    layout: "flush",
    context: THREADS_TAB.context,
    availability: "fixed",
    useVisible: ({ subPath }) => parseView(subPath).kind === "thread",
    component: ThreadsTab,
  });
  registerWorkflowIcons(app);
  registerWorkflowCommands(app);
});
