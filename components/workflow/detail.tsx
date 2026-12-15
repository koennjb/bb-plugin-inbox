// The thread view: a header that says what this is and what you can do, and
// bb's own live chat. The thread's family (dispatcher, parents, sub-threads)
// is in the Threads tab of bb's side panel; the header button shows or hides it.
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  experimental_useProviders as useProviders,
  ThreadChat,
  ThreadTitle,
  useBbNavigate,
  useSdk,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { isBusy, type Group, type InboxItem, type Lineage } from "@/lib/inbox";
import { useThreadsTab } from "@/lib/panel";
import type { Route } from "@/lib/contract";
import type { PullRequest } from "@/lib/pull-requests";
import { relativeTime, useNow, useRefreshButton } from "@/lib/use-workflow";
import { actionTarget, prState, PrStateIcon, RefreshPrsButton, useArchiveAction } from "./inbox";
import { useSnoozeMenu, type OnSnooze } from "./snooze";

const STATUS: Record<Group, { label: string; dot: string; live?: boolean }> = {
  dispatching: {
    label: "Dispatching",
    dot: "bg-[var(--timeline-accent)]",
    live: true,
  },
  "needs-you": { label: "Needs you", dot: "bg-[var(--attention)]" },
  "in-progress": {
    label: "In progress",
    dot: "bg-[var(--timeline-accent)]",
    live: true,
  },
  done: { label: "Done", dot: "bg-[var(--success)]" },
  snoozed: { label: "Snoozed", dot: "bg-muted-foreground" },
  archived: { label: "Archived", dot: "bg-muted-foreground" },
};

/**
 * The status dot. Running work gets a heartbeat: the dot breathes while two
 * soft rings ripple out of it, a beat apart. Still for reduced motion.
 */
function StatusDot({
  status,
  className,
}: {
  status: { label: string; dot: string; live?: boolean };
  className?: string;
}) {
  return (
    <span title={status.label} className={cn("relative inline-flex shrink-0", className)}>
      {status.live ? (
        <>
          <span
            aria-hidden
            className={cn(
              "absolute inset-0 rounded-full opacity-60 motion-safe:animate-[workflow-ripple_2s_cubic-bezier(0,0,0.2,1)_infinite]",
              status.dot,
            )}
          />
          <span
            aria-hidden
            className={cn(
              "absolute inset-0 rounded-full opacity-60 motion-safe:animate-[workflow-ripple_2s_cubic-bezier(0,0,0.2,1)_1s_infinite]",
              status.dot,
            )}
          />
        </>
      ) : null}
      <span
        className={cn(
          "relative size-full rounded-full",
          status.dot,
          status.live && "motion-safe:animate-[workflow-breathe_2s_ease-in-out_infinite]",
        )}
      />
      {status.live ? (
        <style>{`
          @keyframes workflow-ripple { 0% { transform: scale(1); opacity: .55 } 80%, 100% { transform: scale(3.2); opacity: 0 } }
          @keyframes workflow-breathe { 0%, 100% { transform: scale(1) } 50% { transform: scale(1.18) } }
        `}</style>
      ) : null}
    </span>
  );
}

/** One labeled fact: a row of the details list, label and value in aligned columns. */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1.5 text-foreground">{children}</dd>
    </div>
  );
}

function FieldLink({ children, onClick, title }: { children: ReactNode; onClick: () => void; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="group inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded text-left transition-colors duration-150 hover:text-[var(--timeline-accent)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {children}
      <Icon name="inbox/arrow-right" className="size-3 shrink-0 opacity-50 group-hover:opacity-100" />
    </button>
  );
}

/** How many PRs show before "Show all". */
const PR_PREVIEW = 3;

/** The thread's PRs in a small card, one per line: state, number, title. Each opens on GitHub. */
function PullRequestList({ prs, tree }: { prs: readonly PullRequest[]; tree: readonly PluginSidebarThread[] }) {
  const [all, setAll] = useState(false);
  const { refreshing, refresh } = useRefreshButton(tree);
  const shown = all ? prs : prs.slice(0, PR_PREVIEW);
  return (
    <section
      aria-label="Pull requests"
      className="w-full min-w-0 max-w-[30rem] rounded-lg border border-[var(--border-seam)] py-1"
    >
      <h3 className="flex items-center gap-1.5 px-3 pb-0.5 pt-1.5 text-xs text-muted-foreground">
        Pull requests
        <span className="tabular-nums">{prs.length}</span>
        <span className="-my-1 ml-auto">
          <RefreshPrsButton refreshing={refreshing} onRefresh={refresh} />
        </span>
      </h3>
      <ul className="flex flex-col px-1">
        {shown.map((pr) => {
          const state = prState(pr);
          return (
            <li key={pr.url}>
              <a
                href={pr.url}
                target="_blank"
                rel="noreferrer"
                title={`#${pr.number} ${pr.title}\nOpen on GitHub`}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] transition-colors duration-150 hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <PrStateIcon pr={pr} className="size-3.5" />
                <span className="shrink-0 tabular-nums text-muted-foreground">#{pr.number}</span>
                <span className="min-w-0 flex-1 truncate">{pr.title}</span>
                <span className="shrink-0 text-xs" style={{ color: `var(${state.color})` }}>
                  {state.label}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
      {prs.length > PR_PREVIEW ? (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className="mx-1 mb-0.5 cursor-pointer rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {all ? "Show fewer" : `Show all ${prs.length}`}
        </button>
      ) : null}
    </section>
  );
}

export function Detail({
  threadId,
  item,
  threadById,
  lineage,
  routes,
  projectName,
  pullRequestsOf,
  inboxHidden,
  onShowInbox,
  onSetDone,
  onSnooze,
  onOpen,
  onClose,
  onBack,
  dispatcherLabel,
  workstream,
  onOpenWorkstream,
}: {
  /** The thread on screen: an inbox item, one of its sub-threads, or a dispatcher. */
  threadId: string;
  /** The inbox item it belongs to, if any. */
  item: InboxItem | null;
  threadById: ReadonlyMap<string, PluginSidebarThread>;
  lineage: Lineage;
  routes: readonly Route[];
  projectName: ReadonlyMap<string, string>;
  /** The PRs one thread opened (not its sub-threads'). */
  pullRequestsOf: (threadId: string) => readonly PullRequest[];
  dispatcherLabel: string | null;
  inboxHidden: boolean;
  onShowInbox: () => void;
  onSetDone: (item: InboxItem, done: boolean) => void;
  onSnooze: OnSnooze;
  /** Open another thread in this view. */
  onOpen: (threadId: string) => void;
  /** Close the thread and go back to the compose view. */
  onClose: () => void;
  /** On phones: back to the inbox list. Switches to the compact header. */
  onBack?: () => void;
  /** The workstream this thread belongs to, if any. */
  workstream: { id: string; name: string } | null;
  /** Open a workstream's view. */
  onOpenWorkstream: (sectionId: string) => void;
}) {
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const threadsTab = useThreadsTab();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const { providers } = useProviders();
  const now = useNow();
  const thread = threadById.get(threadId);
  const snooze = useSnoozeMenu(item?.thread.id === threadId ? item : null, now, onSnooze);
  const archive = useArchiveAction(thread);
  const dispatcherIds = useMemo(() => new Set(routes.map((r) => r.dispatcherThreadId)), [routes]);
  const isRoot = item?.thread.id === threadId;
  const isDispatcher = dispatcherIds.has(threadId);
  const parentId = lineage.parentOf(threadId);
  // Reached from a dispatcher rather than a bb parent thread.
  const dispatchedBy = parentId && dispatcherIds.has(parentId) && !thread?.parentThreadId ? parentId : null;

  // Reading a reply here counts as reading it in bb. It doesn't close the item:
  // only "Mark done" or a reply does.
  const shouldMarkRead = !!thread && thread.isUnread && !isBusy(thread);
  useEffect(() => {
    if (!shouldMarkRead) return;
    const id = window.setTimeout(() => void sdk.threads.markRead({ threadId }).catch(() => {}), 1500);
    return () => window.clearTimeout(id);
  }, [sdk, threadId, shouldMarkRead]);

  const status = isRoot && item ? STATUS[item.group] : null;
  // The root speaks for its whole tree; a sub-thread for itself.
  const prs = isRoot && item ? item.prs : pullRequestsOf(threadId);
  const prTree = useMemo(() => (isRoot && item ? [item.thread, ...item.descendants] : thread ? [thread] : []), [isRoot, item, thread]);
  const provider = thread ? providers.find((p) => p.id === thread.providerId) : undefined;
  const branch = thread?.environment?.branchName;
  const project = thread ? projectName.get(thread.projectId) : undefined;

  // What the thread is: details on the left, PRs beside them; stacked when the column is narrow.
  const details = (
    <>
      <div className="@container mt-4">
        <div className="flex flex-col gap-4 @2xl:flex-row @2xl:items-start @2xl:gap-10">
          <dl className="grid w-full max-w-[24rem] shrink-0 grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-[13px] leading-5 @2xl:w-[22rem]">
            {isDispatcher ? (
              <Field label="Role">
                <Icon name="inbox/send" className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">
                  Dispatcher
                  {dispatcherLabel ? <span className="truncate text-muted-foreground">{dispatcherLabel}</span> : null}
                </span>
              </Field>
            ) : null}
            {!isDispatcher && project ? (
              <Field label="Project">
                <span className="truncate">{project}</span>
              </Field>
            ) : null}
            {!isDispatcher && branch ? (
              <Field label="Branch">
                <span title={branch} className="truncate font-mono text-[12px]">
                  {branch}
                </span>
              </Field>
            ) : null}
            {thread ? (
              <Field label="Agent">
                <ProviderIcon
                  providerKind="agent"
                  provider={provider ?? { id: thread.providerId }}
                  aria-hidden
                  className="size-3.5 shrink-0"
                />
                <span className="truncate">{provider?.displayName ?? thread.providerId}</span>
              </Field>
            ) : null}
            {thread ? (
              <Field label="Started">
                <span title={new Date(thread.createdAt).toLocaleString()} className="truncate">
                  {relativeTime(thread.createdAt, now) === "now"
                    ? "just now"
                    : `${relativeTime(thread.createdAt, now)} ago`}
                </span>
              </Field>
            ) : null}
            {thread?.parentThreadId ? (
              <Field label="Parent">
                <FieldLink onClick={() => onOpen(thread.parentThreadId!)} title="Open the parent thread">
                  <span className="truncate">
                    <ThreadTitle threadId={thread.parentThreadId} />
                  </span>
                </FieldLink>
              </Field>
            ) : null}
            {dispatchedBy ? (
              <Field label="Routed by">
                <FieldLink onClick={() => onOpen(dispatchedBy)} title="Open the dispatcher that routed this">
                  <span className="truncate">Dispatcher</span>
                </FieldLink>
              </Field>
            ) : null}
            {onBack && workstream ? (
              <Field label="Workstream">
                <FieldLink onClick={() => onOpenWorkstream(workstream.id)} title="Open the workstream">
                  <Icon name="Layers" className="size-3.5 shrink-0 opacity-70" />
                  <span className="truncate">{workstream.name}</span>
                </FieldLink>
              </Field>
            ) : null}
          </dl>
          {prs.length > 0 ? <PullRequestList prs={prs} tree={prTree} /> : null}
        </div>
      </div>
    </>
  );

  const chat = (
    <div className="flex min-h-0 flex-1">
      <div className="min-w-0 flex-1">
        {/* bb's thread page centers its composer at reading width; an embedded
            chat doesn't, so match it here. */}
        <ThreadChat
          key={threadId}
          threadId={threadId}
          variant="full"
          className="[&_[data-app-composer]]:mx-auto [&_[data-app-composer]]:max-w-[728px]"
        />
      </div>
    </div>
  );

  // Phones: Back to the inbox, the title, one main action, and the details
  // folded away so the chat keeps the screen.
  // Phones: one thin row (back, a status dot, the title on one line, the
  // thread menu). Tapping the title shows the full title and the details.
  // Mark done, Archive and Reopen live in the thread menu.
  if (onBack) {
    const stateActions =
      isRoot && item?.group === "needs-you"
        ? [
            {
              key: "workflow-done",
              group: "1_state",
              action: { label: "Mark done", icon: "Check", run: () => onSetDone(item, true) },
            },
          ]
        : isRoot && item?.group === "done"
          ? [
              ...(archive
                ? [
                    {
                      key: "workflow-archive",
                      group: "1_state",
                      action: { label: "Archive", icon: "Archive", run: () => void archive.run() },
                    },
                  ]
                : []),
              {
                key: "workflow-reopen",
                group: "1_state",
                action: { label: "Reopen", icon: "Inbox", run: () => onSetDone(item, false) },
              },
            ]
          : [];
    return (
      <div className="flex h-full min-h-0 flex-col">
        <header className="border-b border-[var(--border-seam)] px-1.5 py-1">
          <div className="flex items-center">
            <Button
              variant="ghost"
              size="sm"
              onClick={onBack}
              aria-label="Back to inbox"
              className="size-9 shrink-0 px-0"
            >
              <Icon name="ChevronLeft" className="size-5" />
            </Button>
            <button
              type="button"
              onClick={() => setDetailsOpen((v) => !v)}
              aria-expanded={detailsOpen}
              aria-label={detailsOpen ? "Hide details" : "Show details"}
              className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {status ? <StatusDot status={status} className="size-2" /> : null}
              <span
                className={cn(
                  "min-w-0 flex-1 text-[15px] font-semibold leading-5 tracking-tight",
                  detailsOpen ? "break-words py-1.5 [&_*]:whitespace-normal" : "truncate",
                )}
              >
                <ThreadTitle threadId={threadId} />
              </span>
              <Icon
                name="ChevronDown"
                className={cn(
                  "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
                  detailsOpen && "rotate-180",
                )}
              />
            </button>
            {thread ? (
              <ThreadActionsMenu
                thread={actionTarget(thread)}
                inline={[...stateActions, ...snooze.inline]}
                align="end"
                trigger={(props) => (
                  <Button
                    {...props}
                    variant="ghost"
                    size="sm"
                    aria-label="Thread actions"
                    className="size-9 shrink-0 px-0"
                  >
                    <Icon name="MoreHorizontal" className="size-5" />
                  </Button>
                )}
              />
            ) : null}
          </div>
          {detailsOpen ? <div className="px-2.5 pb-2">{details}</div> : null}
        </header>
        {chat}
        {snooze.dialog}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="border-b border-[var(--border-seam)] px-6 pb-3.5 pt-4">
        {/* Title and actions share a row while there's room; the actions wrap below a narrow title. */}
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          {inboxHidden ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={onShowInbox}
              aria-label="Show inbox"
              className="-ml-2 mt-0.5 w-8 px-0"
            >
              <Icon name="PanelLeft" />
            </Button>
          ) : null}
          <div className="min-w-[14rem] flex-1">
            <div className="flex items-start gap-2.5">
              <h2 className="line-clamp-2 min-w-0 break-words text-lg [&_*]:whitespace-normal font-semibold leading-7 tracking-tight">
                <ThreadTitle threadId={threadId} />
              </h2>
              {status ? (
                <span className="mt-1 inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--surface-recessed)] px-2 text-xs font-medium text-foreground">
                  <StatusDot status={status} className="size-1.5" />
                  {status.label}
                </span>
              ) : null}
              {workstream ? (
                <button
                  type="button"
                  aria-label={`Back to ${workstream.name}`}
                  onClick={() => onOpenWorkstream(workstream.id)}
                  className="mt-1 inline-flex h-5 min-w-0 max-w-[14rem] shrink cursor-pointer items-center gap-1 rounded-full px-2 text-xs text-muted-foreground ring-1 ring-inset ring-[var(--border-seam)] transition-colors duration-150 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-ring"
                >
                  <Icon name="Layers" className="size-3 shrink-0 opacity-70" />
                  <span className="truncate">{workstream.name}</span>
                </button>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {isRoot && item?.group === "needs-you" ? (
              <Button
                size="sm"
                onClick={() => onSetDone(item, true)}
                aria-keyshortcuts="Meta+Alt+E"
                className="gap-1.5"
              >
                <Icon name="Check" />
                Mark done
              </Button>
            ) : isRoot && item?.group === "done" ? (
              <>
                {archive ? (
                  <Button size="sm" onClick={() => void archive.run()} className="gap-1.5">
                    <Icon name="Archive" />
                    Archive
                  </Button>
                ) : null}
                <Button variant="ghost" size="sm" onClick={() => onSetDone(item, false)}>
                  Reopen
                </Button>
              </>
            ) : isRoot && item?.group === "snoozed" ? (
              <Button size="sm" onClick={() => onSnooze(item, Date.now())} className="gap-1.5">
                <Icon name="Bell" fallback="Clock" />
                Wake now
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" onClick={() => navigate.toThread(threadId)}>
              Open thread
            </Button>
            {thread ? (
              <ThreadActionsMenu
                thread={actionTarget(thread)}
                inline={snooze.inline}
                align="end"
                trigger={(props) => (
                  <Button {...props} variant="ghost" size="sm" aria-label="Thread actions" className="w-8 px-0">
                    <Icon name="MoreHorizontal" />
                  </Button>
                )}
              />
            ) : null}
            <Button
              variant={threadsTab.showing ? "secondary" : "ghost"}
              size="sm"
              onClick={threadsTab.toggle}
              aria-label={threadsTab.showing ? "Hide threads panel" : "Show threads panel"}
              aria-pressed={threadsTab.showing}
              className="w-8 px-0"
            >
              <Icon name="inbox/panel-right" />
            </Button>
            <span aria-hidden className="mx-0.5 h-5 w-px bg-[var(--border-seam)]" />
            <Button
              variant="ghost"
              size="sm"
              onClick={onClose}
              aria-label="Close and go to New task"
              aria-keyshortcuts="Escape"
              className="w-8 px-0"
            >
              <Icon name="X" />
            </Button>
          </div>
        </div>

        {details}
      </header>
      {chat}
      {snooze.dialog}
    </div>
  );
}
