// Snooze in a thread's menu: a "Snooze" submenu of presets plus a custom time,
// and "Wake now" on a snoozed thread. The custom time asks in a small dialog.
import { useState } from "react";
import type { PluginThreadActionsInlineItem } from "@get-bb/plugin-sdk/app";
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
import type { InboxItem } from "@/lib/inbox";
import { formatWake, parseDateTimeLocal, snoozePresets, toDateTimeLocal } from "@/lib/snooze";

export type OnSnooze = (item: InboxItem, until: number | null) => void;

const CUSTOM = "custom";

/** Threads you can snooze: anything open. Dispatching and archived threads aren't yours to park. */
export const canSnooze = (item: InboxItem) =>
  item.group === "needs-you" || item.group === "in-progress" || item.group === "done" || item.group === "snoozed";

/**
 * The menu items for an item, and the dialog the custom choice opens (render
 * it beside the row). `inline` is empty where snoozing isn't offered.
 */
export function useSnoozeMenu(item: InboxItem | null, now: number, onSnooze: OnSnooze) {
  const [picking, setPicking] = useState(false);
  const inline: PluginThreadActionsInlineItem[] = [];
  if (item && canSnooze(item)) {
    const snoozed = item.reason.kind === "snoozed" ? item.reason.until : null;
    inline.push({
      key: "workflow-snooze",
      group: "1_state",
      action: {
        label: snoozed ? "Snooze again" : "Snooze",
        icon: "AlarmClock",
        ...(snoozed ? { detail: `Until ${formatWake(snoozed, now)}` } : {}),
        choices: {
          items: [
            ...snoozePresets(now).map((p) => ({ id: p.id, label: `${p.label} · ${formatWake(p.at, now)}` })),
            { id: CUSTOM, label: "Pick date and time…", icon: "CalendarClock" },
          ],
        },
        run: ({ value }) => {
          if (value === CUSTOM) return setPicking(true);
          const preset = snoozePresets(Date.now()).find((p) => p.id === value);
          if (preset) onSnooze(item, preset.at);
        },
      },
    });
    if (snoozed) {
      inline.push({
        key: "workflow-wake",
        group: "1_state",
        action: { label: "Wake now", icon: "Bell", run: () => onSnooze(item, Date.now()) },
      });
    }
  }
  const dialog = picking && item ? <SnoozeDialog onOpenChange={setPicking} now={now} onPick={(at) => onSnooze(item, at)} /> : null;
  return { inline, dialog };
}

/** Mounted only while open, so each opening starts from tomorrow morning. */
function SnoozeDialog({
  onOpenChange,
  now,
  onPick,
}: {
  onOpenChange: (open: boolean) => void;
  now: number;
  onPick: (at: number) => void;
}) {
  const [value, setValue] = useState(() => toDateTimeLocal(snoozePresets(now).find((p) => p.id === "tomorrow")!.at));
  const at = parseDateTimeLocal(value, Date.now());
  return (
    <AlertDialog open onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Snooze until</AlertDialogTitle>
          <AlertDialogDescription>
            The thread leaves your inbox and comes back under Needs you at this time.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <input
          type="datetime-local"
          autoFocus
          value={value}
          min={toDateTimeLocal(now)}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && at !== null) {
              onPick(at);
              onOpenChange(false);
            }
          }}
          aria-label="Wake time"
          className="h-9 w-full rounded-lg border border-[var(--border-seam)] bg-background/70 px-2.5 text-sm outline-none focus:border-[var(--input)]"
        />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={at === null} onClick={() => at !== null && onPick(at)}>
            Snooze
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
