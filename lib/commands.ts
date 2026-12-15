// Inbox shortcuts as bb-native commands. They appear in bb's command
// palette and its keyboard hints, and you can rebind them in bb's settings.
// Commands run outside React, so they reach the open Inbox page through
// this small event bus. They're only available while the page is open.
import { useEffect, useRef } from "react";
import type { PluginAppBuilder, PluginCommandShortcut } from "@get-bb/plugin-sdk/app";

export type WorkflowCommand = "new-task" | "mark-done" | "toggle-inbox" | "search" | "close" | "next" | "previous" | "refresh-prs";

const bus = new EventTarget();
let openPages = 0;

const COMMANDS: ReadonlyArray<{ id: WorkflowCommand; title: string; shortcut?: PluginCommandShortcut }> = [
  { id: "new-task", title: "Inbox: New task", shortcut: { key: "n", mod: true, alt: true } },
  { id: "mark-done", title: "Inbox: Mark done", shortcut: { key: "e", mod: true, alt: true } },
  { id: "toggle-inbox", title: "Inbox: Show or hide inbox", shortcut: { key: "b", mod: true, alt: true } },
  { id: "search", title: "Inbox: Search inbox", shortcut: { key: "f", mod: true, alt: true } },
  { id: "next", title: "Inbox: Next item in inbox", shortcut: { key: "j", mod: true, alt: true } },
  { id: "previous", title: "Inbox: Previous item in inbox", shortcut: { key: "k", mod: true, alt: true } },
  { id: "close", title: "Inbox: Close thread and go to New task" },
  { id: "refresh-prs", title: "Inbox: Refresh pull requests of selected item" },
];

export function registerWorkflowCommands(app: PluginAppBuilder) {
  for (const command of COMMANDS) {
    app.commands.register({
      id: command.id,
      title: command.title,
      ...(command.shortcut ? { defaultShortcut: command.shortcut } : {}),
      isAvailable: () => openPages > 0,
      run: () => {
        bus.dispatchEvent(new CustomEvent(command.id));
      },
    });
  }
}

/** Handle workflow commands while this page is mounted. */
export function useWorkflowCommands(handlers: Record<WorkflowCommand, () => void>) {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    openPages += 1;
    const listeners = COMMANDS.map(({ id }) => {
      const listener = () => latest.current[id]();
      bus.addEventListener(id, listener);
      return [id, listener] as const;
    });
    return () => {
      openPages -= 1;
      for (const [id, listener] of listeners) bus.removeEventListener(id, listener);
    };
  }, []);
}
