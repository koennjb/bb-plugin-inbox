// Snoozing a thread: "ask me again at this time". Pure, so the rules live in one place:
//
// - `snoozed` maps a root thread to the time it wakes (epoch ms). Snoozing is
//   yours to do, like done; nothing snoozes a thread for you.
// - Until then the thread sits in the Snoozed section (see buildInbox). A
//   snooze hides everything, new questions included: you chose the time.
// - At the wake time it lands in Needs you, newest first, until you act on it.
// - Presets are in local time and only offered when they are still ahead and
//   distinct from each other.
import type { InboxItem } from "./inbox";

export interface SnoozePreset {
  id: string;
  label: string;
  at: number;
}

const MORNING = 9;
const EVENING = 18;

function at(base: Date, dayOffset: number, hour: number, minute = 0): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, hour, minute);
}

/** The quick choices for `now`: later today, this evening, tomorrow morning, next week. */
export function snoozePresets(now: number): SnoozePreset[] {
  const date = new Date(now);
  const presets: SnoozePreset[] = [];

  // Three hours on, rounded up to the half hour, but only while it's still today and not late.
  const later = new Date(now + 3 * 3_600_000);
  later.setSeconds(0, 0);
  if (later.getMinutes() % 30 !== 0) later.setMinutes(later.getMinutes() < 30 ? 30 : 60);
  if (later.getDate() === date.getDate() && later.getHours() < 21) {
    presets.push({ id: "later", label: "Later today", at: later.getTime() });
  }
  const evening = at(date, 0, EVENING);
  // Closer than that, it is nearly "later today" again.
  if (evening.getTime() - now >= 4 * 3_600_000) presets.push({ id: "evening", label: "This evening", at: evening.getTime() });
  presets.push({ id: "tomorrow", label: "Tomorrow morning", at: at(date, 1, MORNING).getTime() });
  // The next Monday that isn't tomorrow.
  const untilMonday = ((8 - date.getDay()) % 7) || 7;
  presets.push({ id: "next-week", label: "Next week", at: at(date, untilMonday === 1 ? 8 : untilMonday, MORNING).getTime() });
  return presets;
}

/** When a wake time is, in a few words: "Today 6:00 PM", "Tomorrow 9:00 AM", "Mon 9:00 AM", "Dec 18, 9:00 AM". */
export function formatWake(wakeAt: number, now: number): string {
  const wake = new Date(wakeAt);
  const time = wake.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const today = new Date(now);
  const days = Math.round(
    (new Date(wake.getFullYear(), wake.getMonth(), wake.getDate()).getTime() -
      new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) /
      86_400_000,
  );
  if (days <= 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days < 7) return `${wake.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  return `${wake.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

/** The value of a `datetime-local` input for a time (local, to the minute). */
export function toDateTimeLocal(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The time a `datetime-local` value means, or null when it is empty, invalid or not ahead of `now`. */
export function parseDateTimeLocal(value: string, now: number): number | null {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) && ms > now ? ms : null;
}

/** Snoozed items, soonest wake first. */
export const byWake = (items: readonly InboxItem[]): InboxItem[] => [...items].sort((a, b) => a.sortAt - b.sortAt);

/** The next time anything wakes after `now`, or null. */
export function nextWake(snoozed: Readonly<Record<string, number>>, now: number): number | null {
  let next: number | null = null;
  for (const wakeAt of Object.values(snoozed)) if (wakeAt > now && (next === null || wakeAt < next)) next = wakeAt;
  return next;
}
