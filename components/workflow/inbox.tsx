// The inbox column: search, a project filter, three sections and one row per
// root thread. Each row leads with a tile saying what kind of attention it
// wants (a question, a PR, a finished reply), then the title, the agent and
// project, and a PR badge when there is one. Right-clicking a row opens bb's
// own thread menu (pin, rename, archive, Move to section…) with "Mark done" /
// "Reopen" added. bb's own "Move to section" moves a thread between workstreams.
//
// Pinned threads, and in the workstream layout pinned workstreams, sit in a
// Pinned section above everything else, out of their usual place.
//
// The workstream layout keeps the same status sections, but each workstream
// (one of bb's own thread sections) is a single row in the most urgent section
// of its threads; clicking it opens the workstream's view. Threads in no
// workstream stay ordinary rows.
import { forwardRef, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useProviders as useProviders,
  experimental_useThreadActions as useThreadActions,
  ThreadTitle,
  type PluginSidebarThread,
  type PluginThreadActionTarget,
  type PluginThreadActionsInlineItem,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Group, InboxItem, Reason } from "@/lib/inbox";
import { isPinnedItem } from "@/lib/pins";
import { isSelectable, pruneSelection, selectableIds, selectionState, setMany, tick } from "@/lib/selection";
import type { PullRequest } from "@/lib/pull-requests";
import { relativeTime, useRefreshPullRequests, type InboxLayout } from "@/lib/use-workflow";
import { workstreamKey } from "@/lib/view";
import { renamedLabel, statusOf, threadRows, workstreamRowKey, type Status, type StatusRow, type Workstream } from "@/lib/workstreams";
import { byWake, formatWake } from "@/lib/snooze";
import { PrHoverCard } from "./pr-hover";
import { SelectionBar, useBulkActions } from "./selection-bar";
import { useSnoozeMenu, type OnSnooze } from "./snooze";

export const GROUPS: ReadonlyArray<{ id: Group; title: string; empty: string }> = [
  { id: "needs-you", title: "Needs you", empty: "You're all caught up." },
  { id: "in-progress", title: "In progress", empty: "Nothing running." },
  { id: "done", title: "Done", empty: "Nothing closed out yet." },
  { id: "snoozed", title: "Snoozed", empty: "Nothing snoozed." },
  { id: "archived", title: "Archived", empty: "Nothing archived." },
];

export interface WorkstreamOption {
  id: string;
  name: string;
}

export function actionTarget(thread: PluginSidebarThread): PluginThreadActionTarget {
  return {
    ...thread,
    environment: thread.environment?.id ? { id: thread.environment.id, path: thread.environment.path } : null,
  };
}

/**
 * bb's own Archive action for a thread (same confirmation and cleanup as its
 * thread menu), or null when the thread can't be archived (already archived).
 */
export function useArchiveAction(thread: PluginSidebarThread | undefined) {
  const actions = useThreadActions(thread ? actionTarget(thread) : PLACEHOLDER);
  if (!thread || thread.isArchived) return null;
  return actions.find((entry) => entry.pluginId === "bb--core" && /\/archive$/.test(entry.key))?.action ?? null;
}
const PLACEHOLDER = { id: "", projectId: "" } as unknown as PluginThreadActionTarget;

/** A tint for tiles and badges, from bb's own palette. */
const tint = (color: string) => `color-mix(in oklab, var(${color}) 16%, transparent)`;

export const PR_STATE: Record<string, { label: string; color: string; icon: string }> = {
  open: { label: "Open", color: "--success", icon: "GitPullRequest" },
  // On its way in, like a running thread: nothing for you to do.
  queued: { label: "Queued", color: "--timeline-accent", icon: "GitMerge" },
  draft: { label: "Draft", color: "--muted-foreground", icon: "GitPullRequestDraft" },
  merged: { label: "Merged", color: "--pr-merged", icon: "GitMerge" },
  closed: { label: "Closed", color: "--destructive-text", icon: "GitPullRequestClosed" },
};
export const prState = (pr: PullRequest) => PR_STATE[pr.state] ?? PR_STATE.open!;

/** Why an item is here, as a tile (icon + color) and one short line. */
export function describeReason(reason: Reason): { icon: string; color: string; text: string } | null {
  switch (reason.kind) {
    case "question":
      return { icon: "MessageSquare", color: "--attention", text: "Waiting for your answer" };
    case "dispatcher-replied":
      return { icon: "MessageSquare", color: "--attention", text: "The dispatcher has a question" };
    case "pr-ready":
      return {
        icon: "GitPullRequest",
        color: "--success",
        text: reason.ready > 1 ? `${reason.ready} PRs ready for review` : "Ready for review",
      };
    case "finished":
      return reason.unread
        ? { icon: "CircleCheck", color: "--timeline-accent", text: "Finished with a new reply" }
        : { icon: "CircleCheck", color: "--muted-foreground", text: "Finished" };
    case "dispatching":
      return { icon: "inbox/send", color: "--muted-foreground", text: "Finding the right project and model" };
    case "working":
      return {
        icon: "Clock",
        color: "--timeline-accent",
        text: reason.subThreads > 0 ? `Working on ${reason.running} of ${reason.subThreads + 1} threads` : "Working",
      };
    case "background":
      return {
        icon: "Clock",
        color: "--timeline-accent",
        text: reason.commands > 1 ? `Running ${reason.commands} background commands` : "Running a background command",
      };
    case "snoozed":
      return { icon: "AlarmClock", color: "--muted-foreground", text: "Snoozed" };
    case "woke":
      return { icon: "AlarmClock", color: "--attention", text: "Snooze ended" };
    case "done":
    case "archived":
      return null;
  }
}


/** A PR's state: its icon in the state's color. */
export function PrStateIcon({ pr, className }: { pr: PullRequest; className?: string }) {
  const state = prState(pr);
  return <Icon name={state.icon} fallback="GitPullRequest" className={cn("size-3 shrink-0", className)} style={{ color: `var(${state.color})` }} />;
}

/** "#7543 Draft" in the PR's state color. */
export function PrBadge({ pr, className }: { pr: PullRequest; className?: string }) {
  const state = prState(pr);
  return (
    <span
      className={cn("inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] font-medium tabular-nums", className)}
      style={{ background: tint(state.color), color: `var(${state.color})` }}
    >
      <PrStateIcon pr={pr} />#{pr.number}
      <span className="font-normal opacity-90">{state.label}</span>
    </span>
  );
}

/**
 * A row's PRs in one badge. One PR: its number and state. Several: how many,
 * a dot per PR in its state's color, tinted by the most relevant one; the
 * tooltip lists them all.
 */
/** Re-reads PRs on GitHub now; spins while it does. */
export function RefreshPrsButton({ refreshing, onRefresh, label }: { refreshing: boolean; onRefresh: () => void; label?: boolean }) {
  return (
    <button
      type="button"
      onClick={onRefresh}
      disabled={refreshing}
      aria-label="Refresh pull requests"
      title="Check GitHub for the latest PR status"
      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent"
    >
      <Icon name="inbox/refresh" className={cn("size-3", refreshing && "animate-spin")} />
      {label ? (refreshing ? "Refreshing…" : "Refresh") : null}
    </button>
  );
}

export function PrSummary({ prs, className }: { prs: readonly PullRequest[]; className?: string }) {
  const first = prs[0];
  if (!first) return null;
  if (prs.length === 1) return <PrBadge pr={first} className={className} />;
  const lead = prState(first);
  const counts = new Map<string, number>();
  for (const pr of prs) counts.set(prState(pr).label, (counts.get(prState(pr).label) ?? 0) + 1);
  const summary = [...counts].map(([label, n]) => `${n} ${label.toLowerCase()}`).join(", ");
  return (
    <span
      className={cn("inline-flex h-5 shrink-0 items-center gap-1.5 rounded px-1.5 text-[11px] font-medium tabular-nums", className)}
      style={{ background: tint(lead.color), color: `var(${lead.color})` }}
      aria-label={`${prs.length} pull requests: ${summary}`}
    >
      <PrStateIcon pr={first} />
      {prs.length} PRs
      <span aria-hidden className="flex items-center gap-[3px]">
        {prs.slice(0, 5).map((pr) => (
          <span key={pr.url} className="size-1.5 rounded-full" style={{ background: `var(${prState(pr).color})` }} />
        ))}
      </span>
    </span>
  );
}

/** The row's leading tile: what kind of attention, at a glance. Running work uses bb's own spinner. */
/** Done and archived items are quiet: grey tiles, muted titles, no reason line. */
const settled = (item: InboxItem) => item.group === "done" || item.group === "archived" || item.group === "snoozed";

export function Tile({ item, compact = false }: { item: InboxItem; compact?: boolean }) {
  const reason = describeReason(item.reason);
  const box = compact ? "size-6 rounded-md" : "size-8 rounded-lg";
  if (item.reason.kind === "working" || item.reason.kind === "dispatching" || item.reason.kind === "background") {
    return (
      <span title={reason?.text} className={cn("flex items-center justify-center bg-[var(--surface-recessed)]", box)}>
        <ThreadStatusGlyph indicator={item.reason.kind === "background" ? "background-command" : "runtime"} />
      </span>
    );
  }
  const icon = reason?.icon ?? (item.group === "archived" ? "Archive" : "Check");
  const color = reason?.color ?? "--muted-foreground";
  return (
    <span
      title={reason?.text}
      className={cn("flex items-center justify-center", box)}
      style={{ background: settled(item) ? "var(--surface-recessed)" : tint(color) }}
    >
      <Icon
        name={icon}
        fallback="Circle"
        className={compact ? "size-3.5" : "size-4"}
        style={{ color: settled(item) ? "var(--muted-foreground)" : `var(${color})` }}
      />
    </span>
  );
}

/** A ticked row: a soft tint plus a hairline, apart from the solid fill of the open thread. */
const CHECKED_ROW =
  "bg-[color-mix(in_oklab,var(--timeline-accent)_10%,transparent)] hover:bg-[color-mix(in_oklab,var(--timeline-accent)_14%,transparent)] ring-1 ring-inset ring-[color-mix(in_oklab,var(--timeline-accent)_35%,transparent)]";

const InboxRow = memo(function InboxRow({
  item,
  selected,
  now,
  project,
  provider,
  workstream,
  onSelect,
  onSetDone,
  checked,
  selecting,
  onCheck,
  bulkThreads,
  bulkInline,
  onSnooze,
}: {
  item: InboxItem;
  selected: boolean;
  now: number;
  project: string | undefined;
  provider: { id: string; logoUrl?: string | null; displayName?: string } | undefined;
  /** The row's workstream, shown in the status layout. */
  workstream: string | undefined;
  onSelect: (threadId: string) => void;
  onSetDone: (item: InboxItem, done: boolean) => void;
  /** Ticked for a bulk action. Distinct from `selected`, the thread open in the panel. */
  checked: boolean;
  /** Some row is ticked: every tickable row shows its checkbox, and a click ticks instead of opening. */
  selecting: boolean;
  /** Absent where rows can't be ticked. `range` extends from the last ticked row. */
  onCheck?: (threadId: string, range: boolean) => void;
  /** The ticked threads, given to the ticked rows' right-click menu so bb's own actions act on all of them. */
  bulkThreads?: readonly PluginThreadActionTarget[];
  /** The inbox's own actions on the ticked threads, for a ticked row's menu. */
  bulkInline?: readonly PluginThreadActionsInlineItem[];
  onSnooze: OnSnooze;
}) {
  const done = settled(item);
  const checkable = !!onCheck && isSelectable(item);
  const ticking = checkable && selecting;
  const snooze = useSnoozeMenu(item, now, onSnooze);
  const wakesAt = item.reason.kind === "snoozed" ? item.reason.until : null;
  const fresh = item.group === "needs-you" && (item.thread.isUnread || item.thread.hasPendingInteraction);
  const archive = useArchiveAction(item.thread);
  const tree = useMemo(() => [item.thread, ...item.descendants], [item]);
  const refreshPrs = useRefreshPullRequests();
  const doneAction = item.group === "done"
    ? { label: "Reopen", icon: "Inbox", run: () => onSetDone(item, false) }
    : item.group === "needs-you"
      ? { label: "Mark done", icon: "Check", run: () => onSetDone(item, true) }
      : null;
  const inline: PluginThreadActionsInlineItem[] = checked && bulkInline
    ? [...bulkInline]
    : [
        ...(checkable ? [{ key: "inbox-select", group: "0_select", action: { label: "Select more", icon: "ListChecks", run: () => onCheck(item.thread.id, false) } }] : []),
        ...(doneAction ? [{ key: "workflow-done", group: "1_state", action: doneAction }] : []),
        ...snooze.inline,
        ...(item.prs.length
          ? [{ key: "inbox-refresh-prs", group: "2_pr", action: { label: "Refresh pull requests", icon: "inbox/refresh", run: () => void refreshPrs(tree).catch(() => {}) } }]
          : []),
      ];
  return (
    <li role="presentation" className="group/row relative">
      <ThreadActionsContextMenu thread={actionTarget(item.thread)} experimental_bulkThreads={checked ? bulkThreads : undefined} inline={inline}>
        <button
          type="button"
          role="option"
          aria-selected={selected}
          aria-checked={ticking ? checked : undefined}
          data-row-id={item.thread.id}
          tabIndex={selected ? 0 : -1}
          onClick={(event) => {
            if (checkable && (selecting || event.metaKey || event.ctrlKey || event.shiftKey)) onCheck(item.thread.id, event.shiftKey);
            else onSelect(item.thread.id);
          }}
          onKeyDown={(event) => {
            if (checkable && event.key === "x" && !event.metaKey && !event.ctrlKey && !event.altKey) {
              event.preventDefault();
              onCheck(item.thread.id, event.shiftKey);
            }
          }}
          className={cn(
            "grid w-full cursor-pointer items-center gap-x-3 rounded-xl px-2.5 py-2.5 text-left",
            ticking ? "grid-cols-[1rem_2rem_minmax(0,1fr)]" : "grid-cols-[2rem_minmax(0,1fr)]",
            "transition-colors duration-150 hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            selected && "bg-state-active hover:bg-state-active",
            checked && CHECKED_ROW,
          )}
        >
          {ticking ? (
            <span
              aria-hidden
              className={cn(
                "flex size-4 items-center justify-center rounded-[5px] border transition-colors duration-150",
                checked
                  ? "border-transparent bg-[var(--timeline-accent)] text-background"
                  : "border-muted-foreground/40 text-transparent group-hover/row:border-muted-foreground/70",
              )}
            >
              <Icon name="Check" className="size-3" />
            </span>
          ) : null}
          <Tile item={item} />
          <span className="min-w-0">
            <span className="flex items-baseline gap-2">
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-[13.5px] leading-5",
                  fresh ? "font-semibold text-foreground" : done ? "text-muted-foreground" : "text-foreground",
                )}
              >
                <ThreadTitle threadId={item.thread.id} />
              </span>
              {fresh ? <span aria-label="New" className="size-1.5 shrink-0 self-center rounded-full bg-[var(--timeline-accent)]" /> : null}
              <span
                className={cn(
                  "shrink-0 text-[11px] tabular-nums text-muted-foreground",
                  (archive || wakesAt) && !ticking && "pointer-fine:group-focus-within/row:invisible pointer-fine:group-hover/row:invisible",
                )}
              >
                {wakesAt ? formatWake(wakesAt, now) : relativeTime(item.sortAt, now)}
              </span>
            </span>
            <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs leading-5 text-muted-foreground">
              {item.dispatchedBy ? (
                <span title="Dispatched from here" className="inline-flex shrink-0">
                  <Icon name="inbox/send" className="size-3 opacity-70" />
                </span>
              ) : null}
              {provider ? (
                <span title={provider.displayName ?? provider.id} className="inline-flex shrink-0">
                  <ProviderIcon providerKind="agent" provider={provider} aria-hidden className="size-3.5 opacity-80" />
                </span>
              ) : null}
              {project ? <span className="shrink-0">{project}</span> : null}
              {workstream ? (
                <span title="Workstream" className="inline-flex min-w-0 items-center gap-1 truncate">
                  <Icon name="Layers" className="size-3 shrink-0 opacity-70" />
                  <span className="truncate">{workstream}</span>
                </span>
              ) : null}
              {item.prs.length ? (
                <PrHoverCard prs={item.prs} tree={tree}>
                  <PrSummary prs={item.prs} />
                </PrHoverCard>
              ) : null}
            </span>
          </span>
        </button>
      </ThreadActionsContextMenu>
      {snooze.dialog}
      {/* Over the row's time, on hover: a sibling of the row's button, since buttons can't nest. Not while ticking, where it would act on just this one. */}
      {ticking ? null : wakesAt ? (
        <button
          type="button"
          onClick={() => onSnooze(item, Date.now())}
          aria-label="Wake now"
          title="Wake now"
          className="absolute right-1.5 top-1.5 flex size-7 pointer-coarse:hidden cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[opacity,color,background-color] duration-150 hover:bg-state-hover hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring group-hover/row:opacity-100"
        >
          <Icon name="Bell" fallback="Clock" className="size-3.5" />
        </button>
      ) : archive ? (
        <button
          type="button"
          onClick={() => void archive.run()}
          aria-label="Archive"
          title="Archive"
          className="absolute right-1.5 top-1.5 flex size-7 pointer-coarse:hidden cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[opacity,color,background-color] duration-150 hover:bg-state-hover hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring group-hover/row:opacity-100"
        >
          <Icon name="Archive" className="size-3.5" />
        </button>
      ) : null}
    </li>
  );
});

export function Section({
  title,
  count,
  more = false,
  collapsed,
  onToggle,
  note,
  aside,
  children,
}: {
  title: string;
  count: number;
  /** The count is partial (more can load). */
  more?: boolean;
  collapsed: boolean;
  onToggle: () => void;
  /** A short muted note shown after the title (a workstream's attached note). */
  note?: { text: string; attention?: boolean };
  /** Controls at the end of the heading, beside the toggle. */
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="group/section pb-3">
      <h2 className="sticky top-0 z-10 flex items-center gap-1 bg-[var(--surface-recessed-soft-solid)] px-2 pr-3 pt-2">
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={onToggle}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} className="size-3.5 shrink-0" />
          <span className="truncate">{title}</span>
          {note ? (
            <span
              className={cn(
                "truncate font-normal",
                note.attention ? "text-[var(--destructive-text)]" : "text-muted-foreground/70",
              )}
            >
              {note.text}
            </span>
          ) : null}
          {count > 0 ? (
            <span className="tabular-nums text-muted-foreground/70">
              {count}
              {more ? "+" : ""}
            </span>
          ) : null}
        </button>
        {aside}
      </h2>
      {collapsed ? null : children}
    </section>
  );
}

/**
 * Requests a dispatcher is still routing: a small strip above the sections,
 * only while there are any. Each opens the dispatcher's chat.
 */
function Dispatching({
  items,
  selectedId,
  now,
  onSelect,
}: {
  items: readonly InboxItem[];
  selectedId: string | null;
  now: number;
  onSelect: (threadId: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-label="Dispatching" className="mx-3 mb-2 mt-1 rounded-xl border border-[var(--border-seam)] bg-background/50 p-1">
      <h2 className="flex items-center gap-1.5 px-2 pb-0.5 pt-1.5 text-[11px] font-medium text-muted-foreground">
        <Icon name="inbox/send" className="size-3" />
        Dispatching
      </h2>
      <ul className="flex flex-col">
        {items.map((item) => (
          <li key={item.thread.id}>
            <button
              type="button"
              data-row-id={item.thread.id}
              aria-current={item.thread.id === selectedId ? "true" : undefined}
              onClick={() => onSelect(item.thread.id)}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                item.thread.id === selectedId && "bg-state-active hover:bg-state-active",
              )}
            >
              <span className="flex size-4 shrink-0 items-center justify-center">
                <ThreadStatusGlyph indicator="runtime" size="compact" />
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px]">
                <ThreadTitle threadId={item.thread.id} />
              </span>
              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{relativeTime(item.sortAt, now)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Project chips under the search: "All" plus each project that has items. */
function ProjectFilter({
  projects,
  value,
  onChange,
}: {
  projects: ReadonlyArray<{ id: string; name: string; count: number }>;
  value: string | null;
  onChange: (projectId: string | null) => void;
}) {
  if (projects.length < 2) return null;
  const chip = (active: boolean) =>
    cn(
      "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
      active
        ? "border-transparent bg-foreground text-background"
        : "border-[var(--border-seam)] text-muted-foreground hover:bg-state-hover hover:text-foreground",
    );
  return (
    <div role="group" aria-label="Filter by project" className="flex gap-1.5 overflow-x-auto px-3 pb-2 [scrollbar-width:none]">
      <button type="button" aria-pressed={value === null} onClick={() => onChange(null)} className={chip(value === null)}>
        All
      </button>
      {projects.map((p) => (
        <button
          key={p.id}
          type="button"
          aria-pressed={value === p.id}
          onClick={() => onChange(value === p.id ? null : p.id)}
          className={chip(value === p.id)}
        >
          {p.name}
          <span className="tabular-nums opacity-60">{p.count}</span>
        </button>
      ))}
    </div>
  );
}

/** "2 need you · 1 working", in the colors the status sections use. */
export function Rollup({ needsYou, inProgress }: { needsYou: number; inProgress: number }) {
  const parts: ReactNode[] = [];
  if (needsYou > 0) {
    parts.push(
      <span key="needs" style={{ color: "var(--attention)" }}>
        {needsYou} need{needsYou === 1 ? "s" : ""} you
      </span>,
    );
  }
  if (inProgress > 0) {
    parts.push(
      <span key="working" style={{ color: "var(--timeline-accent)" }}>
        {inProgress} working
      </span>,
    );
  }
  if (parts.length === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums">
      {parts.flatMap((part, i) => (i === 0 ? [part] : [<span key={`sep-${i}`} className="text-muted-foreground/50">·</span>, part]))}
    </span>
  );
}

const headerButton =
  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] transition-[opacity,color,background-color] duration-150 hover:bg-state-hover hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

type ProviderInfo = { id: string; logoUrl?: string | null; displayName?: string };

/** bb's agent providers by id, for the icon on each thread row. */
export function useProviderById(): ReadonlyMap<string, ProviderInfo> {
  const { providers } = useProviders();
  return useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
}

const STATUS_COLOR: Record<Status, string> = {
  "needs-you": "--attention",
  "in-progress": "--timeline-accent",
  done: "--muted-foreground",
};

/** A workstream as one inbox row: its name, note and counts, in the color of the section it sits in. */
const WorkstreamRow = memo(function WorkstreamRow({
  workstream,
  status,
  selected,
  now,
  onOpen,
  onSetPinned,
  onRename,
  onDelete,
}: {
  workstream: Workstream;
  status: Status;
  selected: boolean;
  now: number;
  onOpen: (workstream: Workstream) => void;
  /** Absent where workstreams can't be pinned (inside a workstream's own column). */
  onSetPinned?: (sectionId: string, pinned: boolean) => void;
  /** Rename and delete live on the row, since a one-thread workstream opens its thread, not its view. */
  onRename?: (sectionId: string, name: string) => Promise<unknown>;
  onDelete?: (sectionId: string) => Promise<unknown>;
}) {
  const [editing, setEditing] = useState(false);
  const hasActions = !!(onSetPinned || onRename || onDelete);
  const pinned = workstream.pinnedAt !== undefined;
  const quiet = status === "done";
  const color = STATUS_COLOR[status];
  const { note } = workstream;
  const hasCounts = workstream.needsYou + workstream.inProgress > 0;
  if (editing && onRename) {
    return (
      <li role="presentation" className="px-2.5 py-2">
        <InlineNameInput
          name={workstream.section.name}
          onRename={(name) => onRename(workstream.section.id, name)}
          onDone={() => setEditing(false)}
        />
      </li>
    );
  }
  return (
    <li role="presentation" className="group/row relative">
      <button
        type="button"
        role="option"
        aria-selected={selected}
        data-row-id={workstreamRowKey(workstream)}
        tabIndex={selected ? 0 : -1}
        onClick={() => onOpen(workstream)}
        className={cn(
          "grid w-full cursor-pointer grid-cols-[2rem_minmax(0,1fr)] items-center gap-x-3 rounded-xl px-2.5 py-2.5 text-left",
          "transition-colors duration-150 hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          selected && "bg-state-active hover:bg-state-active",
        )}
      >
        <span
          className="flex size-8 items-center justify-center rounded-lg"
          style={{ background: quiet ? "var(--surface-recessed)" : tint(color) }}
        >
          <Icon name="Layers" className="size-4" style={{ color: `var(${color})` }} />
        </span>
        <span className="min-w-0">
          <span className="flex items-baseline gap-2">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-[13.5px] leading-5",
                status === "needs-you" ? "font-semibold text-foreground" : quiet ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {workstream.section.name}
            </span>
            <span
              className={cn(
                "shrink-0 text-[11px] tabular-nums text-muted-foreground",
                hasActions &&
                  "pointer-coarse:invisible pointer-fine:group-focus-within/row:invisible pointer-fine:group-hover/row:invisible",
              )}
            >
              {relativeTime(workstream.latestAt, now)}
            </span>
          </span>
          {note || hasCounts ? (
            <span className="mt-1 flex min-w-0 items-center gap-2 text-xs leading-5">
              {note ? (
                <span className={cn("min-w-0 truncate", note.attention ? "text-[var(--destructive-text)]" : "text-muted-foreground")}>
                  {note.text}
                </span>
              ) : null}
              <Rollup needsYou={workstream.needsYou} inProgress={workstream.inProgress} />
            </span>
          ) : null}
        </span>
      </button>
      {/* Over the row's time, on hover: a sibling of the row's button, since buttons can't nest. */}
      {hasActions ? (
        <span className="absolute right-1.5 top-1.5 z-10 flex items-center gap-0.5 rounded-md bg-background opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
          {onSetPinned ? (
            <button
              type="button"
              onClick={() => onSetPinned(workstream.section.id, !pinned)}
              aria-label={pinned ? "Unpin workstream" : "Pin workstream"}
              title={pinned ? "Unpin" : "Pin"}
              className="pointer-coarse:hidden flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-[color,background-color] duration-150 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Icon name={pinned ? "PinOff" : "Pin"} fallback="Pin" className="size-3.5" />
            </button>
          ) : null}
          {onRename ? (
            <button
              type="button"
              aria-label={`Rename ${workstream.section.name}`}
              title="Rename"
              onClick={() => setEditing(true)}
              className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-[color,background-color] duration-150 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <Icon name="Pencil" className="size-3.5" />
            </button>
          ) : null}
          {onDelete ? (
            <DeleteWorkstream
              workstream={workstream}
              onDelete={() => onDelete(workstream.section.id)}
              trigger={
                <button
                  type="button"
                  aria-label={`Delete ${workstream.section.name}`}
                  title="Delete"
                  className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-[color,background-color] duration-150 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <Icon name="Trash2" className="size-3.5" />
                </button>
              }
            />
          ) : null}
        </span>
      ) : null}
    </li>
  );
});

/** What the rows need to be ticked: who is, how to tick, and what a ticked row's menu does to them all. */
export interface RowSelection {
  ids: ReadonlySet<string>;
  onCheck: (threadId: string, range: boolean) => void;
  bulkThreads: readonly PluginThreadActionTarget[];
  inline: readonly PluginThreadActionsInlineItem[];
}

/** A list of inbox rows: threads, and in the workstream layout, whole workstreams. */
export function InboxRows({
  rows,
  label,
  selectedId,
  openWorkstreamId,
  now,
  projectName,
  providerById,
  workstreamName,
  onSelect,
  onOpenWorkstream,
  onSetDone,
  onSnooze,
  onSetPinned,
  onRenameWorkstream,
  onDeleteWorkstream,
  selection,
}: {
  rows: readonly StatusRow[];
  label: string;
  /** The selected row: a thread id, or `ws/<sectionId>` for a workstream. */
  selectedId: string | null;
  /** The workstream whose column is open: its row stays highlighted beside a selected thread. */
  openWorkstreamId?: string | null;
  now: number;
  projectName: ReadonlyMap<string, string>;
  providerById: ReadonlyMap<string, ProviderInfo>;
  /** Show each thread's workstream under its title (the status layout). */
  workstreamName?: ReadonlyMap<string, string>;
  onSelect: (threadId: string) => void;
  onOpenWorkstream: (sectionId: string) => void;
  onSetDone: (item: InboxItem, done: boolean) => void;
  onSnooze: OnSnooze;
  /** Pin or unpin a workstream row; omit where that isn't offered. */
  onSetPinned?: (sectionId: string, pinned: boolean) => void;
  onRenameWorkstream?: (sectionId: string, name: string) => Promise<unknown>;
  onDeleteWorkstream?: (sectionId: string) => Promise<unknown>;
  /** Tick rows for a bulk action; omit where that isn't offered. */
  selection?: RowSelection;
}) {
  return (
    <ul role="listbox" aria-label={label} className="flex flex-col gap-0.5 px-2">
      {rows.map((row) =>
        row.kind === "workstream" ? (
          <WorkstreamRow
            key={workstreamKey(row.workstream.section.id)}
            workstream={row.workstream}
            status={statusOf(row.workstream.needsYou, row.workstream.inProgress)}
            selected={selectedId === workstreamRowKey(row.workstream) || openWorkstreamId === row.workstream.section.id}
            now={now}
            onOpen={(w) => (w.items.length === 1 ? onSelect(w.items[0]!.thread.id) : onOpenWorkstream(w.section.id))}
            onSetPinned={onSetPinned}
            onRename={onRenameWorkstream}
            onDelete={onDeleteWorkstream}
          />
        ) : (
          <InboxRow
            key={row.item.thread.id}
            item={row.item}
            selected={row.item.thread.id === selectedId}
            now={now}
            project={projectName.get(row.item.thread.projectId)}
            provider={providerById.get(row.item.thread.providerId) ?? { id: row.item.thread.providerId }}
            workstream={row.item.thread.sectionId ? workstreamName?.get(row.item.thread.sectionId) : undefined}
            onSelect={onSelect}
            onSetDone={onSetDone}
            checked={!!selection?.ids.has(row.item.thread.id)}
            selecting={!!selection && selection.ids.size > 0}
            onCheck={selection?.onCheck}
            bulkThreads={selection?.bulkThreads}
            bulkInline={selection?.inline}
            onSnooze={onSnooze}
          />
        ),
      )}
    </ul>
  );
}

/**
 * A workstream heading's Close button, behind a confirmation. A settled
 * workstream (everything done) shows it as a green "Close" offer; any other
 * shows a quiet X on hover.
 */
export function CloseWorkstream({ workstream, onClose }: { workstream: Workstream; onClose: () => void }) {
  const name = workstream.section.name;
  const open = workstream.items.length - workstream.items.filter((i) => i.group === "done").length;
  return (
    <AlertDialog>
      <TooltipProvider delayDuration={300}>
        <Tooltip>
          <TooltipTrigger asChild>
            <AlertDialogTrigger asChild>
              {workstream.settled ? (
                <button type="button" className={cn(headerButton, "text-foreground")} style={{ background: tint("--success") }}>
                  <Icon name="Check" className="size-3" />
                  Close
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={`Close ${name}`}
                  className={cn(headerButton, "text-muted-foreground opacity-0 group-hover/section:opacity-100 pointer-coarse:opacity-100")}
                >
                  <Icon name="X" className="size-3" />
                </button>
              )}
            </AlertDialogTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {workstream.settled ? "Everything here is done. Close this workstream" : "Close this workstream"}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Close {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {open > 0
              ? open === 1
                ? "1 thread is still open. It keeps running and stays in the status view. "
                : `${open} threads are still open. They keep running and stay in the status view. `
              : ""}
            The workstream moves to Closed, where you can reopen it. A new thread or reply in it reopens it too.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onClose}>Close workstream</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The field a workstream's name turns into: Enter saves, Escape cancels, empty or unchanged is a no-op. */
function InlineNameInput({
  name,
  onRename,
  onDone,
}: {
  name: string;
  onRename: (name: string) => Promise<unknown>;
  /** Leave the field, saved or not. */
  onDone: () => void;
}) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const next = renamedLabel(name, value);
    if (!next) return onDone();
    try {
      await onRename(next);
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  return (
    <div className="min-w-0 flex-1">
      <input
        autoFocus
        value={value}
        maxLength={200}
        onChange={(event) => setValue(event.target.value)}
        onFocus={(event) => event.target.select()}
        onKeyDown={(event) => {
          if (event.key === "Enter") void submit();
          if (event.key === "Escape") {
            event.stopPropagation();
            onDone();
          }
        }}
        onBlur={onDone}
        aria-label="Workstream name"
        className="h-8 w-full rounded-lg border border-[var(--border-seam)] bg-background/70 px-2.5 text-[13px] font-normal outline-none placeholder:text-muted-foreground focus:border-[var(--input)]"
      />
      {error ? <p role="alert" className="mt-1 text-xs text-[var(--destructive-text)]">{error}</p> : null}
    </div>
  );
}

/** A workstream's name with a pencil that turns it into a field. */
export function EditableName({
  name,
  onRename,
  className,
  children,
}: {
  name: string;
  onRename: (name: string) => Promise<unknown>;
  className?: string;
  /** The read-only name. */
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) return <InlineNameInput name={name} onRename={onRename} onDone={() => setEditing(false)} />;
  return (
    <>
      {children}
      <button
        type="button"
        aria-label={`Rename ${name}`}
        title="Rename"
        onClick={() => setEditing(true)}
        className={cn(headerButton, "text-muted-foreground", className)}
      >
        <Icon name="Pencil" className="size-3" />
      </button>
    </>
  );
}

/** Deletes a workstream for good, after a confirmation that says its threads stay. */
export function DeleteWorkstream({
  workstream,
  onDelete,
  trigger,
}: {
  workstream: Workstream;
  onDelete: () => Promise<unknown>;
  trigger: ReactNode;
}) {
  const name = workstream.section.name;
  const [error, setError] = useState<string | null>(null);
  const count = workstream.items.length;
  return (
    <AlertDialog onOpenChange={() => setError(null)}>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {count > 0 ? `Its ${count === 1 ? "thread is" : `${count} threads are`} kept and become unfiled. ` : ""}
            Only the workstream is deleted, and this can't be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p role="alert" className="text-xs text-[var(--destructive-text)]">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              // Stay open if it fails, so the error shows.
              event.preventDefault();
              onDelete().catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
            }}
          >
            Delete workstream
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** "New workstream" at the top of the workstream layout: a button that becomes a name field. */
function NewWorkstream({ onCreate }: { onCreate: (name: string) => Promise<unknown> }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!editing) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="mx-4 mb-1 flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Icon name="Plus" className="size-3.5" />
        New workstream
      </button>
    );
  }
  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      await onCreate(trimmed);
      setName("");
      setEditing(false);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  return (
    <div className="mx-4 mb-2">
      <input
        autoFocus
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void submit();
          if (event.key === "Escape") {
            setName("");
            setEditing(false);
          }
        }}
        onBlur={() => {
          if (!name.trim()) setEditing(false);
        }}
        placeholder="Workstream name, e.g. Verse"
        aria-label="New workstream name"
        className="h-8 w-full rounded-lg border border-[var(--border-seam)] bg-background/70 px-2.5 text-[13px] outline-none placeholder:text-muted-foreground focus:border-[var(--input)]"
      />
      {error ? <p role="alert" className="mt-1 text-xs text-[var(--destructive-text)]">{error}</p> : null}
    </div>
  );
}

const NO_WORKSTREAM = "inbox:none";

export const InboxPane = forwardRef<
  HTMLDivElement,
  {
    items: readonly InboxItem[];
    allItems: readonly InboxItem[];
    query: string;
    onQueryChange: (query: string) => void;
    searchRef: React.RefObject<HTMLInputElement | null>;
    projectFilter: string | null;
    onProjectFilterChange: (projectId: string | null) => void;
    /** The selected row: a thread id, or `ws/<sectionId>` for a workstream. */
    selectedId: string | null;
    /** The workstream whose column is open. */
    openWorkstreamId?: string | null;
    projectName: ReadonlyMap<string, string>;
    now: number;
    collapsedGroups: readonly Group[];
    onToggleGroup: (group: Group) => void;
    onSelect: (threadId: string) => void;
    onOpenWorkstream: (sectionId: string) => void;
    onSetDone: (item: InboxItem, done: boolean) => void;
    onSnooze: OnSnooze;
    onCompose: () => void;
    composing: boolean;
    /** Hide the inbox; absent on phones, where it's its own screen. */
    onCollapse?: () => void;
    /** Narrow placement (bb's sidebar): an icon-only New task. */
    narrow?: boolean;
    /** Extra controls at the end of the header. */
    headerActions?: ReactNode;
    loading: boolean;
    /** More archived threads to load, or null when all are here. */
    archivedMore: { loading: boolean; load: () => void } | null;
    layout: InboxLayout;
    onLayoutChange: (layout: InboxLayout) => void;
    workstreamSections: Record<Status, StatusRow[]>;
    /** Pinned threads (and in the workstream layout, workstreams), kept above everything else. */
    pinned: readonly StatusRow[];
    pinnedCollapsed: boolean;
    onTogglePinned: () => void;
    onSetPinned: (sectionId: string, pinned: boolean) => void;
    onRenameWorkstream: (sectionId: string, name: string) => Promise<unknown>;
    onDeleteWorkstream: (sectionId: string) => Promise<unknown>;
    closedWorkstreams: readonly Workstream[];
    workstreamOptions: readonly WorkstreamOption[];
    closedOpen: boolean;
    onToggleClosed: () => void;
    onSetClosed: (sectionId: string, closed: boolean) => void;
    onCreateWorkstream: (name: string) => Promise<unknown>;
  }
>(function InboxPane(props, ref) {
  const { items, query, selectedId, projectName, now } = props;
  const workstreamName = useMemo(
    () => new Map(props.workstreamOptions.map((w) => [w.id, w.name])),
    [props.workstreamOptions],
  );
  const byWorkstream = props.layout === "workstreams";
  const providerById = useProviderById();
  const rows = (list: readonly StatusRow[], label: string) => (
    <InboxRows
      rows={list}
      label={label}
      selectedId={selectedId}
      openWorkstreamId={props.openWorkstreamId}
      selection={selection}
      now={now}
      projectName={projectName}
      providerById={providerById}
      workstreamName={byWorkstream ? undefined : workstreamName}
      onSelect={props.onSelect}
      onOpenWorkstream={props.onOpenWorkstream}
      onSetDone={props.onSetDone}
      onSnooze={props.onSnooze}
      onSetPinned={props.onSetPinned}
      onRenameWorkstream={props.onRenameWorkstream}
      onDeleteWorkstream={props.onDeleteWorkstream}
    />
  );
  const byGroup = useMemo(() => {
    const by: Record<Group, InboxItem[]> = { dispatching: [], "needs-you": [], "in-progress": [], done: [], snoozed: [], archived: [] };
    for (const item of items) if (!isPinnedItem(item)) by[item.group].push(item);
    by.snoozed = byWake(by.snoozed);
    return by;
  }, [items]);
  const projects = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of props.allItems) if (item.group !== "archived") counts.set(item.thread.projectId, (counts.get(item.thread.projectId) ?? 0) + 1);
    return [...counts]
      .map(([id, count]) => ({ id, name: projectName.get(id) ?? "Project", count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [props.allItems, projectName]);
  const needs = items.filter((i) => i.group === "needs-you").length;
  const filtering = query.trim().length > 0 || props.projectFilter !== null;

  // Rows ticked for a bulk action. Only rows you can see are ticked: what is
  // hidden (a collapsed section, a filter) or archived drops out of the selection.
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const searching = query.trim().length > 0;
  const tickable = new Map<string, string[]>();
  if (props.pinned.length > 0 && (searching || !props.pinnedCollapsed)) tickable.set("pinned", selectableIds(props.pinned));
  for (const group of GROUPS) {
    if (group.id === "archived" || (!searching && props.collapsedGroups.includes(group.id))) continue;
    // The workstream layout has no Snoozed status: its Snoozed section lists threads, as the status layout does.
    const list = byWorkstream && group.id !== "snoozed" ? props.workstreamSections[group.id as Status] : threadRows(byGroup[group.id]);
    tickable.set(group.id, selectableIds(list));
  }
  const order = [...tickable.values()].flat();
  const orderKey = order.join(",");
  const orderRef = useRef(order);
  orderRef.current = order;
  useEffect(() => setSelected((prev) => pruneSelection(prev, new Set(orderRef.current))), [orderKey]);
  const check = useCallback((id: string, range: boolean) => {
    const from = anchor.current;
    anchor.current = id;
    setSelected((prev) => tick(prev, orderRef.current, from, id, range));
  }, []);
  const clear = useCallback(() => setSelected(new Set()), []);
  const itemById = useMemo(() => new Map(items.map((i) => [i.thread.id, i])), [items]);
  const ticked = useMemo(
    () => order.filter((id) => selected.has(id)).map((id) => itemById.get(id)!),
    [selected, orderKey, itemById], // eslint-disable-line react-hooks/exhaustive-deps
  );
  // A ticked row's right-click menu gets bb's own batch actions (Archive, Delete, Mark read, Pin) plus these.
  const bulk = useBulkActions(ticked, props.onSetDone, clear);
  const { toClose, toReopen, setDone: setDoneAll, move: moveAll } = bulk;
  const inline = useMemo<PluginThreadActionsInlineItem[]>(
    () => [
      ...(toClose.length > 0
        ? [{ key: "inbox-done", group: "1_state", action: { label: `Mark ${toClose.length} done`, icon: "Check", run: () => setDoneAll(toClose, true) } }]
        : []),
      ...(toReopen.length > 0
        ? [{ key: "inbox-reopen", group: "1_state", action: { label: `Reopen ${toReopen.length}`, icon: "Inbox", run: () => setDoneAll(toReopen, false) } }]
        : []),
      {
        key: "inbox-move",
        group: "2_organize",
        action: {
          label: "Move to workstream",
          icon: "Layers",
          choices: {
            items: [
              ...props.workstreamOptions.map((w) => ({ id: w.id, label: w.name })),
              { id: NO_WORKSTREAM, label: "No workstream" },
            ],
          },
          run: ({ value }) => moveAll(value === NO_WORKSTREAM || !value ? null : value),
        },
      },
      { key: "inbox-clear", group: "1_state", action: { label: "Clear selection", icon: "X", run: clear } },
    ],
    [toClose, toReopen, setDoneAll, moveAll, clear, props.workstreamOptions],
  );
  const selection = useMemo<RowSelection>(
    () => ({ ids: selected, onCheck: check, bulkThreads: ticked.map((i) => actionTarget(i.thread)), inline }),
    [selected, check, ticked, inline],
  );
  const selectAll = (key: string, title: string) => {
    const ids = tickable.get(key);
    if (selected.size === 0 || !ids || ids.length === 0) return undefined;
    const all = selectionState(ids, selected) === "all";
    return (
      <button
        type="button"
        aria-label={`${all ? "Deselect" : "Select"} all in ${title}`}
        onClick={() => setSelected((prev) => setMany(prev, ids, !all))}
        className={cn(headerButton, "text-muted-foreground")}
      >
        {all ? "Deselect all" : "Select all"}
      </button>
    );
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || selected.size === 0 || event.target instanceof HTMLInputElement) return;
        // React bubbles keys from portals, such as an open right-click menu, through here too: Esc there only closes the menu.
        if (!event.currentTarget.contains(event.target as Node)) return;
        // Clear the selection before the page's own Escape (close the open thread) sees it.
        event.preventDefault();
        event.stopPropagation();
        clear();
      }}
    >
      <header className={cn("flex items-center gap-2 px-4 pb-2.5 pt-3.5", props.narrow && "px-3 pt-1.5")}>
        <h1 className="text-[15px] font-semibold">Inbox</h1>
        {needs > 0 ? (
          <span
            className="rounded-full px-2 py-0.5 text-xs font-medium tabular-nums"
            style={{ background: tint("--attention"), color: "var(--attention)" }}
          >
            {needs} need{needs === 1 ? "s" : ""} you
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant={byWorkstream ? "secondary" : "ghost"}
            size="sm"
            aria-pressed={byWorkstream}
            onClick={() => props.onLayoutChange(byWorkstream ? "status" : "workstreams")}
            aria-label={byWorkstream ? "Group by status" : "Group by workstream"}
            className="w-8 px-0"
          >
            <Icon name="Layers" />
          </Button>
          {props.narrow ? (
            <Button
              variant={props.composing ? "secondary" : "ghost"}
              size="sm"
              onClick={props.onCompose}
              aria-label="New task"
              className="w-8 px-0"
            >
              <Icon name="Plus" />
            </Button>
          ) : (
            <Button
              variant={props.composing ? "secondary" : "ghost"}
              size="sm"
              onClick={props.onCompose}
              className="gap-1.5"
            >
              <Icon name="Plus" />
              New task
            </Button>
          )}
          {props.headerActions}
          {props.onCollapse ? (
            <Button variant="ghost" size="sm" onClick={props.onCollapse} aria-label="Hide inbox" className="w-8 px-0">
              <Icon name="PanelLeft" />
            </Button>
          ) : null}
        </div>
      </header>

      <div className="px-3 pb-2">
        <label className="flex h-8 items-center gap-2 rounded-lg border border-[var(--border-seam)] bg-background/70 px-2.5 text-sm transition-colors duration-150 focus-within:border-[var(--input)]">
          <Icon name="Search" className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={props.searchRef}
            value={query}
            onChange={(event) => props.onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                props.onQueryChange("");
                event.currentTarget.blur();
              }
            }}
            placeholder="Search title, branch or PR"
            aria-label="Search the inbox"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
          />
          {query ? (
            <button
              type="button"
              onClick={() => props.onQueryChange("")}
              aria-label="Clear search"
              className="cursor-pointer rounded-sm text-muted-foreground hover:text-foreground"
            >
              <Icon name="X" className="size-3.5" />
            </button>
          ) : null}
        </label>
      </div>
      <ProjectFilter projects={projects} value={props.projectFilter} onChange={props.onProjectFilterChange} />

      <div ref={ref} className="min-h-0 flex-1 overflow-y-auto pb-6">
        {props.pinned.length > 0 ? (
          <Section
            title="Pinned"
            count={props.pinned.length}
            collapsed={!query.trim() && props.pinnedCollapsed}
            onToggle={props.onTogglePinned}
            aside={selectAll("pinned", "Pinned")}
          >
            {rows(props.pinned, "Pinned")}
          </Section>
        ) : null}
        <Dispatching items={byGroup.dispatching} selectedId={selectedId} now={now} onSelect={props.onSelect} />
        {filtering && items.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted-foreground">Nothing matches.</p>
        ) : byWorkstream ? (
          <>
            {filtering ? null : <NewWorkstream onCreate={props.onCreateWorkstream} />}
            {GROUPS.slice(0, 3).map((group) => {
              const status = group.id as Status;
              const list = props.workstreamSections[status];
              if (filtering && list.length === 0) return null;
              return (
                <Section
                  key={group.id}
                  title={group.title}
                  count={list.length}
                  collapsed={!query.trim() && props.collapsedGroups.includes(group.id)}
                  onToggle={() => props.onToggleGroup(group.id)}
                  aside={selectAll(group.id, group.title)}
                >
                  {list.length === 0 ? (
                    <p className="px-5 pb-2 pt-0.5 text-xs text-muted-foreground/80">{props.loading ? "Loading…" : group.empty}</p>
                  ) : (
                    rows(list, group.title)
                  )}
                </Section>
              );
            })}
            {byGroup.snoozed.length > 0 ? (
              <Section
                title="Snoozed"
                count={byGroup.snoozed.length}
                collapsed={!query.trim() && props.collapsedGroups.includes("snoozed")}
                onToggle={() => props.onToggleGroup("snoozed")}
                aside={selectAll("snoozed", "Snoozed")}
              >
                {rows(threadRows(byGroup.snoozed), "Snoozed")}
              </Section>
            ) : null}
            {props.closedWorkstreams.length > 0 ? (
              <Section
                title="Closed"
                count={props.closedWorkstreams.length}
                collapsed={!props.closedOpen}
                onToggle={props.onToggleClosed}
              >
                <ul aria-label="Closed workstreams" className="flex flex-col gap-0.5 px-2">
                  {props.closedWorkstreams.map((w) => (
                    <li key={w.section.id} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] text-muted-foreground">
                      <Icon name="Layers" className="size-3.5 shrink-0 opacity-70" />
                      <EditableName name={w.section.name} onRename={(name) => props.onRenameWorkstream(w.section.id, name)}>
                        <span className="min-w-0 flex-1 truncate">{w.section.name}</span>
                      </EditableName>
                      <DeleteWorkstream
                        workstream={w}
                        onDelete={() => props.onDeleteWorkstream(w.section.id)}
                        trigger={
                          <button type="button" aria-label={`Delete ${w.section.name}`} title="Delete" className={cn(headerButton, "text-muted-foreground")}>
                            <Icon name="Trash2" className="size-3" />
                          </button>
                        }
                      />
                      <button type="button" onClick={() => props.onSetClosed(w.section.id, false)} className={cn(headerButton, "text-muted-foreground")}>
                        Reopen
                      </button>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}
          </>
        ) : (
          GROUPS.map((group) => {
            const list = byGroup[group.id];
            if ((filtering || group.id === "snoozed") && list.length === 0) return null;
            const collapsed = !query.trim() && props.collapsedGroups.includes(group.id);
            return (
              <Section
                key={group.id}
                title={group.title}
                count={list.length}
                more={group.id === "archived" && !!props.archivedMore}
                collapsed={collapsed}
                onToggle={() => props.onToggleGroup(group.id)}
                aside={selectAll(group.id, group.title)}
              >
                {list.length === 0 ? (
                  <p className="px-5 pb-2 pt-0.5 text-xs text-muted-foreground/80">
                    {props.loading ? "Loading…" : group.empty}
                  </p>
                ) : (
                  rows(threadRows(list), group.title)
                )}
                {group.id === "archived" && props.archivedMore ? (
                  <button
                    type="button"
                    disabled={props.archivedMore.loading}
                    onClick={props.archivedMore.load}
                    className="mx-4 mt-1 cursor-pointer rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground disabled:cursor-default focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {props.archivedMore.loading ? "Loading…" : "Load more"}
                  </button>
                ) : null}
              </Section>
            );
          })
        )}
      </div>
      {selected.size > 0 ? (
        <SelectionBar ticked={ticked} actions={bulk} workstreamOptions={props.workstreamOptions} onClear={clear} />
      ) : null}
    </div>
  );
});
