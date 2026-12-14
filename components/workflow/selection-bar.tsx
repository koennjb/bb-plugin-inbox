// The bar under the inbox while threads are ticked: Mark done, Archive, and
// the rest under "…". Every action runs over the whole batch, then clears it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useSdk } from "@get-bb/plugin-sdk/app";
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
} from "@/components/ui/alert-dialog";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { InboxItem } from "@/lib/inbox";
import type { WorkstreamOption } from "./inbox";

const plural = (n: number) => (n === 1 ? "1 thread" : `${n} threads`);

/** What can be done to the ticked threads. Each action covers the batch, then calls `onDone`. */
export function useBulkActions(ticked: readonly InboxItem[], onSetDone: (item: InboxItem, done: boolean) => void, onDone: () => void) {
  const sdk = useSdk();
  const toClose = useMemo(() => ticked.filter((i) => i.group === "needs-you"), [ticked]);
  const toReopen = useMemo(() => ticked.filter((i) => i.group === "done"), [ticked]);
  const anyUnread = ticked.some((i) => i.thread.isUnread);
  const allPinned = ticked.length > 0 && ticked.every((i) => i.thread.isPinned);
  const each = useCallback(
    async (run: (threadId: string) => Promise<unknown>) => {
      const ids = ticked.map((i) => i.thread.id);
      onDone();
      const results = await Promise.allSettled(ids.map(run));
      for (const r of results) if (r.status === "rejected") console.error("Inbox batch action failed", r.reason);
    },
    [ticked, onDone],
  );
  return {
    toClose,
    toReopen,
    anyUnread,
    allPinned,
    setDone: useCallback(
      (list: readonly InboxItem[], done: boolean) => {
        for (const item of list) onSetDone(item, done);
        onDone();
      },
      [onSetDone, onDone],
    ),
    move: (sectionId: string | null) => each((threadId) => sdk.threads.update({ threadId, sectionId })),
    // archiveAll takes the threads under each one along, as bb's own Archive does.
    archive: () => each((threadId) => sdk.threads.archiveAll({ threadId })),
    remove: () => each((threadId) => sdk.threads.delete({ threadId, childThreadsConfirmed: true })),
    markRead: (read: boolean) => each((threadId) => (read ? sdk.threads.markRead({ threadId }) : sdk.threads.markUnread({ threadId }))),
    pin: (on: boolean) => each((threadId) => (on ? sdk.threads.pin({ threadId }) : sdk.threads.unpin({ threadId }))),
  };
}
export type BulkActions = ReturnType<typeof useBulkActions>;

/** A menu that opens upward from its trigger, since the bar sits at the bottom of the window. */
function UpMenu({
  trigger,
  open,
  onOpenChange,
  label,
  children,
}: {
  trigger: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onOpenChange(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open, onOpenChange]);
  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        // Esc closes the menu, and leaves the selection alone.
        event.stopPropagation();
        onOpenChange(false);
      }}
    >
      {trigger}
      {open ? (
        <div
          role="menu"
          aria-label={label}
          className="absolute bottom-full right-0 z-20 mb-1.5 flex w-64 flex-col overflow-hidden rounded-xl border border-[var(--border-seam)] bg-popover text-popover-foreground shadow-lg"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

const ITEM =
  "flex w-full cursor-pointer items-center gap-2.5 truncate rounded-md px-2.5 py-1.5 text-left text-[13px] leading-5 transition-colors duration-150 hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none";

function MenuItem({ icon, onClick, destructive, children }: { icon: string; onClick: () => void; destructive?: boolean; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" onClick={onClick} className={cn(ITEM, destructive && "text-[var(--destructive-text)]")}>
      <Icon name={icon} className={cn("size-3.5 shrink-0", !destructive && "text-muted-foreground")} />
      <span className="truncate">{children}</span>
    </button>
  );
}

/** The workstreams to move to, with a filter, since there can be many. */
function MovePicker({ options, onBack, onPick }: { options: readonly WorkstreamOption[]; onBack: () => void; onPick: (sectionId: string | null) => void }) {
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();
  const shown = needle ? options.filter((w) => w.name.toLowerCase().includes(needle)) : options;
  return (
    <>
      <div className="flex shrink-0 items-center border-b border-[var(--border-seam)] pl-1">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Icon name="ChevronLeft" className="size-3.5" />
        </button>
        <input
          autoFocus
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && shown.length === 1) onPick(shown[0]!.id);
          }}
          placeholder="Move to workstream"
          aria-label="Find a workstream"
          className="h-9 min-w-0 flex-1 bg-transparent px-2 text-[13px] outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div className="max-h-64 overflow-y-auto p-1">
        {shown.map((w) => (
          <button key={w.id} type="button" role="menuitem" onClick={() => onPick(w.id)} className={cn(ITEM, "block")}>
            {w.name}
          </button>
        ))}
        {needle && shown.length === 0 ? <p className="px-2.5 py-1.5 text-[13px] text-muted-foreground">No match</p> : null}
      </div>
      <div className="shrink-0 border-t border-[var(--border-seam)] p-1">
        <button type="button" role="menuitem" onClick={() => onPick(null)} className={cn(ITEM, "block text-muted-foreground")}>
          No workstream
        </button>
      </div>
    </>
  );
}

export function SelectionBar({
  ticked,
  actions,
  workstreamOptions,
  onClear,
}: {
  ticked: readonly InboxItem[];
  actions: BulkActions;
  workstreamOptions: readonly WorkstreamOption[];
  onClear: () => void;
}) {
  const [menu, setMenu] = useState<"closed" | "actions" | "move">("closed");
  const [confirm, setConfirm] = useState<"archive" | "delete" | null>(null);
  const setMenuOpen = useCallback((open: boolean) => setMenu(open ? "actions" : "closed"), []);
  const n = ticked.length;
  const running = ticked.some((i) => i.group === "in-progress");
  // The primary action is Mark done; when nothing ticked can be marked done but some can reopen, Reopen takes its place.
  const primaryReopens = actions.toClose.length === 0 && actions.toReopen.length > 0;
  const run = (action: () => unknown) => {
    setMenu("closed");
    void action();
  };

  return (
    <div
      role="toolbar"
      aria-label="Selected threads"
      className="flex items-center gap-1.5 border-t border-[var(--border-seam)] bg-[var(--surface-recessed-soft-solid)] px-3 py-2"
    >
      <button
        type="button"
        onClick={onClear}
        aria-label="Clear selection"
        title="Clear selection (Esc)"
        className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Icon name="X" className="size-3.5" />
      </button>
      <span className="min-w-0 flex-1 truncate text-xs tabular-nums text-foreground">{n} selected</span>
      {primaryReopens ? (
        <Button size="sm" onClick={() => actions.setDone(actions.toReopen, false)} className="gap-1.5">
          <Icon name="Inbox" />
          Reopen
        </Button>
      ) : (
        <Button
          size="sm"
          disabled={actions.toClose.length === 0}
          onClick={() => actions.setDone(actions.toClose, true)}
          className="gap-1.5"
        >
          <Icon name="Check" />
          Mark done
        </Button>
      )}
      <Button variant="outline" size="sm" onClick={() => setConfirm("archive")} className="gap-1.5">
        <Icon name="Archive" />
        Archive
      </Button>
      <UpMenu
        open={menu !== "closed"}
        onOpenChange={setMenuOpen}
        label={menu === "move" ? "Move to workstream" : "More actions"}
        trigger={
          <Button
            variant="ghost"
            size="sm"
            aria-label="More actions"
            aria-haspopup="menu"
            aria-expanded={menu !== "closed"}
            data-state={menu !== "closed" ? "open" : "closed"}
            onClick={() => setMenu((m) => (m === "closed" ? "actions" : "closed"))}
            className="w-8 px-0"
          >
            <Icon name="Ellipsis" />
          </Button>
        }
      >
        {menu === "move" ? (
          <MovePicker options={workstreamOptions} onBack={() => setMenu("actions")} onPick={(id) => run(() => actions.move(id))} />
        ) : (
          <div className="p-1">
            {!primaryReopens && actions.toReopen.length > 0 ? (
              <MenuItem icon="Inbox" onClick={() => run(() => actions.setDone(actions.toReopen, false))}>
                Reopen {plural(actions.toReopen.length)}
              </MenuItem>
            ) : null}
            <MenuItem icon="Layers" onClick={() => setMenu("move")}>
              Move to workstream…
            </MenuItem>
            <MenuItem icon={actions.anyUnread ? "MailOpen" : "Mail"} onClick={() => run(() => actions.markRead(actions.anyUnread))}>
              {actions.anyUnread ? "Mark read" : "Mark unread"}
            </MenuItem>
            <MenuItem icon={actions.allPinned ? "PinOff" : "Pin"} onClick={() => run(() => actions.pin(!actions.allPinned))}>
              {actions.allPinned ? "Unpin" : "Pin"}
            </MenuItem>
            <div role="separator" className="my-1 h-px bg-[var(--border-seam)]" />
            <MenuItem icon="Trash2" destructive onClick={() => run(() => setConfirm("delete"))}>
              Delete…
            </MenuItem>
          </div>
        )}
      </UpMenu>
      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm === "delete" ? "Delete" : "Archive"} {plural(n)}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "delete"
                ? "Threads under them are deleted too. This can't be undone."
                : `${running ? "This will stop current work. " : ""}Threads under them are archived too. Archived threads stay available and can be unarchived.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void (confirm === "delete" ? actions.remove() : actions.archive())}
              className={confirm === "delete" ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : undefined}
            >
              {confirm === "delete" ? "Delete" : "Archive"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
