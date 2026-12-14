// The workstream column: one workstream's threads, grouped by what they need,
// in a narrow column between the inbox and the main pane (a full screen on
// phones). The header names the workstream, with its note, rollup and close
// control; the body is the inbox's own status sections listing only this
// workstream's threads. Reuses the inbox's sections, rows and controls so the
// two read the same.
import type { JSX } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Group, InboxItem } from "@/lib/inbox";
import { threadRows, type Workstream } from "@/lib/workstreams";
import type { OnSnooze } from "./snooze";
import { CloseWorkstream, DeleteWorkstream, EditableName, GROUPS, InboxRows, Rollup, Section, useProviderById } from "./inbox";

export function WorkstreamColumn(props: {
  /** The workstream, or null while loading. */
  workstream: Workstream | null;
  /** True when you closed it: header offers Reopen instead of Close. */
  closed: boolean;
  /** The inbox item the main pane shows, highlighted when it's in this workstream. */
  selectedId: string | null;
  now: number;
  projectName: ReadonlyMap<string, string>;
  collapsedGroups: readonly Group[];
  onToggleGroup: (group: Group) => void;
  inboxHidden: boolean;
  onShowInbox: () => void;
  onSelect: (threadId: string) => void;
  onSetDone: (item: InboxItem, done: boolean) => void;
  onSnooze: OnSnooze;
  onSetClosed: (sectionId: string, closed: boolean) => void;
  /** Rejects with a message to show in the field. */
  onRename: (sectionId: string, name: string) => Promise<unknown>;
  /** Deletes the workstream; its threads become unfiled. */
  onDelete: (sectionId: string) => Promise<unknown>;
  /** Close the column (the X). */
  onClose: () => void;
  /** On phones: back to the inbox list, in place of the X. */
  onBack?: () => void;
}): JSX.Element {
  const {
    workstream,
    closed,
    selectedId,
    now,
    projectName,
    collapsedGroups,
    onToggleGroup,
    inboxHidden,
    onShowInbox,
    onSelect,
    onSetDone,
    onSnooze,
    onSetClosed,
    onRename,
    onDelete,
    onClose,
    onBack,
  } = props;
  // Called once, before any early return.
  const providerById = useProviderById();

  if (!workstream) return <p className="p-6 text-sm text-muted-foreground">Loading…</p>;

  const id = workstream.section.id;
  const note = workstream.note;
  const hasCounts = workstream.needsYou + workstream.inProgress > 0;

  // Reopen when you closed it; otherwise offer to close a settled workstream.
  const stateAction = closed ? (
    <Button variant="ghost" size="sm" onClick={() => onSetClosed(id, false)}>
      Reopen
    </Button>
  ) : workstream.settled ? (
    <CloseWorkstream workstream={workstream} onClose={() => onSetClosed(id, true)} />
  ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--surface-recessed-soft-solid)]">
      <header className="border-b border-[var(--border-seam)] px-1.5 py-1">
        <div className="flex items-center">
          {onBack ? (
            <Button variant="ghost" size="sm" onClick={onBack} aria-label="Back to inbox" className="size-9 shrink-0 px-0">
              <Icon name="ChevronLeft" className="size-5" />
            </Button>
          ) : inboxHidden ? (
            <Button variant="ghost" size="sm" onClick={onShowInbox} aria-label="Show inbox" className="size-9 shrink-0 px-0">
              <Icon name="PanelLeft" />
            </Button>
          ) : null}
          <EditableName name={workstream.section.name} onRename={(name) => onRename(id, name)} className="size-8 px-0">
            <span className="min-w-0 flex-1 truncate px-1.5 text-[15px] font-semibold leading-5 tracking-tight" title={workstream.section.name}>
              {workstream.section.name}
            </span>
          </EditableName>
          <span className="flex shrink-0 items-center gap-1 pr-0.5">
            {stateAction}
            <DeleteWorkstream
              workstream={workstream}
              onDelete={async () => {
                await onDelete(id);
                onClose();
              }}
              trigger={
                <Button variant="ghost" size="sm" aria-label={`Delete ${workstream.section.name}`} className="size-8 px-0">
                  <Icon name="Trash2" />
                </Button>
              }
            />
            {onBack ? null : (
              <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close workstream" className="size-8 px-0">
                <Icon name="X" />
              </Button>
            )}
          </span>
        </div>
        {note || hasCounts ? (
          <div className="flex items-center gap-2 px-3 pb-2">
            {note ? (
              <p className={cn("truncate text-xs", note.attention ? "text-[var(--destructive-text)]" : "text-muted-foreground/70")}>
                {note.text}
              </p>
            ) : null}
            <Rollup needsYou={workstream.needsYou} inProgress={workstream.inProgress} />
          </div>
        ) : null}
      </header>
      {/* The workstream's own threads, by what they need. A closed workstream still lists them; only its header changes. */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-6">
        {workstream.items.length === 0 ? (
          <p className="px-5 py-4 text-sm text-muted-foreground">No open threads.</p>
        ) : (
          GROUPS.slice(0, 3).map((group) => {
            const list = workstream.items.filter((i) => i.group === group.id);
            if (list.length === 0) return null;
            return (
              <Section
                key={group.id}
                title={group.title}
                count={list.length}
                collapsed={collapsedGroups.includes(group.id)}
                onToggle={() => onToggleGroup(group.id)}
              >
                <InboxRows
                  rows={threadRows(list)}
                  label={group.title}
                  selectedId={selectedId}
                  now={now}
                  projectName={projectName}
                  providerById={providerById}
                  onSelect={onSelect}
                  onOpenWorkstream={() => {}}
                  onSetDone={onSetDone}
                  onSnooze={onSnooze}
                />
              </Section>
            );
          })
        )}
      </div>
    </div>
  );
}
