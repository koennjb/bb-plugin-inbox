// The compose view: the right pane when nothing is open. A roomy place to
// write what needs doing, and right under it what you dispatched recently and
// where each one went.
import { useState } from "react";
import {
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useProviders as useProviders,
  useBbNavigate,
  ThreadTitle,
  type NewThreadRequest,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { isBusy } from "@/lib/inbox";
import { relativeTime, usePersistentState } from "@/lib/use-workflow";
import type { DispatchInput, Route } from "@/lib/contract";

const RECENT = 6;

function Recent({
  routes,
  threadById,
  now,
  onOpen,
  projectName,
}: {
  routes: readonly Route[];
  threadById: ReadonlyMap<string, PluginSidebarThread>;
  now: number;
  onOpen: (threadId: string) => void;
  projectName: ReadonlyMap<string, string>;
}) {
  const recent = [...routes]
    // Dispatchers are archived once they hand off, so keep anything we can still show.
    .filter((r) => threadById.has(r.dispatcherThreadId) || r.workerThreadIds.some((id) => threadById.has(id)))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, RECENT);
  if (recent.length === 0) return null;

  return (
    <section aria-label="Recently dispatched" className="mt-10">
      <h2 className="px-1 pb-2 text-xs font-medium text-muted-foreground">Recently dispatched</h2>
      <ul className="flex flex-col divide-y divide-[var(--border-seam)] overflow-hidden rounded-xl border border-[var(--border-seam)]">
        {recent.map((route) => {
          const dispatcher = threadById.get(route.dispatcherThreadId);
          const workers = route.workerThreadIds.flatMap((id) => threadById.get(id) ?? []);
          const deciding = !!dispatcher && isBusy(dispatcher);
          const target = workers[0] ?? dispatcher;
          if (!target) return null;
          return (
            <li key={route.dispatcherThreadId}>
              <button
                type="button"
                onClick={() => onOpen(target.id)}
                className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors duration-150 hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <ThreadStatusGlyph indicator={target.indicator} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">
                    <ThreadTitle threadId={target.id} />
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {deciding
                      ? "Dispatcher is finding the right project and model…"
                      : workers.length > 1
                        ? `Started ${workers.length} threads`
                        : workers.length === 1
                          ? `Handed off to ${projectName.get(workers[0]!.projectId) ?? "a project"}`
                          : dispatcher?.hasPendingInteraction || dispatcher?.isUnread
                            ? "The dispatcher has a question"
                            : "Not handed off"}
                  </span>
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">{relativeTime(route.createdAt, now)}</span>
                <Icon name="ChevronRight" className="size-4 text-muted-foreground" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}


/**
 * What you just sent: the thread id (null while sending) and your words. A
 * direct start has no dispatcher: its thread is the work itself.
 */
type LastSent = { dispatcherId: string | null; text: string; direct?: boolean };

/**
 * What you just dispatched, and where it went. It reads the dispatch record,
 * not just bb's thread list, so it keeps working after the dispatcher hands off
 * and is archived.
 */
function JustSent({
  sent,
  routes,
  threadById,
  projectName,
  onOpen,
  onDismiss,
}: {
  sent: LastSent;
  routes: readonly Route[];
  threadById: ReadonlyMap<string, PluginSidebarThread>;
  projectName: ReadonlyMap<string, string>;
  onOpen: (threadId: string) => void;
  onDismiss: () => void;
}) {
  const navigate = useBbNavigate();
  const { providers } = useProviders();
  const direct = !!sent.direct;
  const dispatcherId = direct ? null : sent.dispatcherId;
  const dispatcher = dispatcherId ? threadById.get(dispatcherId) : undefined;
  const route = dispatcherId ? routes.find((r) => r.dispatcherThreadId === dispatcherId) : undefined;
  const workers = direct
    ? (sent.dispatcherId ? [threadById.get(sent.dispatcherId)] : []).flatMap((t) => t ?? [])
    : (route?.workerThreadIds ?? []).flatMap((id) => threadById.get(id) ?? []);
  const state: "sending" | "routing" | "asking" | "started" =
    workers.length > 0
      ? "started"
      : direct
        ? "sending"
        : !dispatcherId || !dispatcher || isBusy(dispatcher)
        ? dispatcherId
          ? "routing"
          : "sending"
        : "asking";
  const heading = {
    sending: direct ? "Starting…" : "Sending to the dispatcher…",
    routing: "The dispatcher is picking a project and model…",
    asking: "The dispatcher has a question before it starts",
    started: workers.length > 1 ? `Started ${workers.length} threads` : "Started",
  }[state];

  return (
    <section
      aria-label="Just dispatched"
      aria-live="polite"
      className="mt-4 overflow-hidden rounded-2xl border border-[var(--border-seam)] bg-[var(--surface-recessed-soft-solid)] motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1"
    >
      <header className="flex items-center gap-2 px-4 pb-2 pt-3 text-xs text-muted-foreground">
        {state === "started" ? (
          <Icon name="CircleCheck" className="size-3.5 text-[var(--success)]" />
        ) : state === "asking" ? (
          <Icon name="MessageSquare" className="size-3.5 text-[var(--attention)]" />
        ) : (
          <ThreadStatusGlyph indicator="runtime" size="compact" />
        )}
        <span className={cn("flex-1", state !== "started" && "text-foreground")}>{heading}</span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="cursor-pointer rounded-sm p-0.5 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Icon name="X" className="size-3.5" />
        </button>
      </header>

      {state === "started" ? (
        <ul className="flex flex-col gap-2 px-2 pb-2">
          {workers.map((thread) => {
            const provider = providers.find((p) => p.id === thread.providerId);
            const branch = thread.environment?.branchName;
            return (
              <li key={thread.id}>
                <button
                  type="button"
                  onClick={() => onOpen(thread.id)}
                  className="group/card flex w-full cursor-pointer items-center gap-3.5 rounded-xl border border-[var(--border-seam)] bg-background px-4 py-3.5 text-left shadow-[0_1px_2px_rgb(0_0_0/0.08)] transition-colors duration-150 hover:border-[var(--input)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-recessed)]">
                    <ProviderIcon providerKind="agent" provider={provider ?? { id: thread.providerId }} aria-hidden className="size-4.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 truncate text-[15px] font-medium text-foreground">
                        <ThreadTitle threadId={thread.id} />
                      </span>
                      <ThreadStatusGlyph indicator={thread.indicator} size="compact" />
                    </span>
                    <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="shrink-0">{provider?.displayName ?? thread.providerId}</span>
                      <Icon name="Folder" className="ml-1.5 size-3.5 shrink-0" />
                      <span className="shrink-0">{projectName.get(thread.projectId) ?? "Project"}</span>
                      {branch ? (
                        <>
                          <Icon name="GitBranch" className="ml-1.5 size-3.5 shrink-0" />
                          <span className="min-w-0 truncate" title={branch}>
                            {branch}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors duration-150 group-hover/card:bg-state-hover">
                    Open
                    <Icon name="inbox/arrow-right" className="size-3.5" />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="flex items-start gap-3 px-4 pb-3.5">
          <p className="line-clamp-2 min-w-0 flex-1 border-l-2 border-[var(--border-seam)] pl-3 text-sm leading-6 text-muted-foreground">
            {sent.text}
          </p>
          {dispatcherId && dispatcher ? (
            <Button size="sm" variant={state === "asking" ? "default" : "secondary"} onClick={() => onOpen(dispatcherId)} className="shrink-0 gap-1">
              {state === "asking" ? "Answer" : "Watch"}
              <Icon name="inbox/arrow-right" className="size-3.5" />
            </Button>
          ) : null}
        </div>
      )}

      {state === "started" && dispatcherId ? (
        <footer className="border-t border-[var(--border-seam)] px-4 py-2 text-xs text-muted-foreground">
          Routed by the dispatcher.{" "}
          <button
            type="button"
            onClick={() => navigate.toThread(dispatcherId)}
            className="cursor-pointer underline decoration-dotted underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            See how it decided
          </button>
        </footer>
      ) : null}
    </section>
  );
}

/** The workstream picker's "New workstream…" entry. */
const NEW_WORKSTREAM = "workflow:new";

type Mode = DispatchInput["mode"];

/** The prompt's words, for the "just sent" card. */
function promptText(request: NewThreadRequest) {
  return request.input
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

export function ComposeView({
  onDispatch,
  routes,
  threadById,
  now,
  onOpen,
  focusRequest,
  projectName,
  workstreamOptions,
}: {
  projectName: ReadonlyMap<string, string>;
  /** Workstreams to file the work under, open ones first. */
  workstreamOptions: readonly { id: string; name: string }[];
  /** Starts a dispatcher (or the work itself) and resolves to its thread id. */
  onDispatch: (input: DispatchInput) => Promise<string>;
  routes: readonly Route[];
  threadById: ReadonlyMap<string, PluginSidebarThread>;
  now: number;
  onOpen: (threadId: string) => void;
  focusRequest: number;
}) {
  const [error, setError] = useState<string | null>(null);
  // Per visit, not remembered: a bypass shouldn't linger into the next task.
  const [mode, setMode] = useState<Mode>("dispatch");
  // A workstream id, NEW_WORKSTREAM (with a name typed beside it), or "" to let the dispatcher decide.
  const [workstreamId, setWorkstreamId] = useState("");
  const [newWorkstream, setNewWorkstream] = useState("");
  const [storedSent, setLastSent] = usePersistentState<LastSent | string | null>("last-dispatch", null);
  // Older versions stored just the id.
  const lastSent: LastSent | null =
    typeof storedSent === "string" ? { dispatcherId: storedSent, text: "" } : storedSent;

  const workstream: DispatchInput["workstream"] =
    workstreamId === NEW_WORKSTREAM
      ? newWorkstream.trim()
        ? { name: newWorkstream.trim() }
        : undefined
      : workstreamId
        ? { sectionId: workstreamId }
        : undefined;

  // Throwing keeps the composer's draft, so a failed send loses nothing.
  const send = async (request: NewThreadRequest) => {
    if (workstreamId === NEW_WORKSTREAM && !newWorkstream.trim()) {
      setError("Name the new workstream first.");
      throw new Error("Name the new workstream first.");
    }
    const words = promptText(request);
    const direct = mode === "start";
    setError(null);
    // Show the card at once; it fills in as the dispatcher starts and routes.
    setLastSent({ dispatcherId: null, text: words, direct });
    try {
      const threadId = await onDispatch({ mode, request, ...(workstream ? { workstream } : {}) });
      if (workstreamId === NEW_WORKSTREAM) {
        setWorkstreamId("");
        setNewWorkstream("");
      }
      setLastSent({ dispatcherId: threadId, text: words, direct });
    } catch (cause) {
      setLastSent(null);
      setError(cause instanceof Error ? cause.message : String(cause));
      throw cause;
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl px-8 pb-16 pt-[14vh] max-md:px-4 max-md:pt-4">
        <h2 className="text-2xl font-semibold tracking-tight text-foreground">What needs doing?</h2>
        <p className="mt-2 max-w-[56ch] text-sm leading-6 text-muted-foreground">
          {mode === "dispatch"
            ? "Describe it the way you would to a teammate. A dispatcher finds the right project and model, then starts the work. It lands in your inbox when it needs you. The project and model below don't apply until you switch to Start."
            : "Starts the work directly with the project and model below, with no dispatcher. It lands in your inbox when it needs you."}
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-1">
          <div role="radiogroup" aria-label="How to start the work" className="flex rounded-lg bg-[var(--surface-recessed)] p-0.5">
            {(
              [
                { value: "dispatch", label: "Dispatch", title: "The dispatcher picks the project and model" },
                { value: "start", label: "Start", title: "Start with the project and model you pick" },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={mode === option.value}
                title={option.title}
                onClick={() => setMode(option.value)}
                className={cn(
                  "cursor-pointer rounded-md px-2.5 py-1 text-xs transition-colors duration-150 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  mode === option.value
                    ? "bg-background text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.08)]"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
          <label className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors duration-150 focus-within:ring-1 focus-within:ring-ring hover:bg-state-hover">
            <Icon name="Layers" className="size-3.5 shrink-0" />
            <span className="sr-only">Workstream</span>
            <select
              value={workstreamId}
              onChange={(event) => setWorkstreamId(event.target.value)}
              title={
                workstreamId
                  ? "The work joins this workstream"
                  : mode === "start"
                    ? "The work joins no workstream"
                    : "The dispatcher picks a workstream, if one fits"
              }
              className="min-w-0 max-w-36 cursor-pointer truncate bg-transparent text-xs text-foreground outline-none"
            >
              <option value="">{mode === "start" ? "No workstream" : "Auto workstream"}</option>
              {workstreamOptions.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
              <option value={NEW_WORKSTREAM}>New workstream…</option>
            </select>
          </label>
          {workstreamId === NEW_WORKSTREAM ? (
            <input
              autoFocus
              value={newWorkstream}
              onChange={(event) => setNewWorkstream(event.target.value)}
              placeholder="Name"
              aria-label="New workstream name"
              className="h-6 w-28 min-w-0 rounded-md border border-[var(--border-seam)] bg-background/70 px-1.5 text-xs outline-none placeholder:text-muted-foreground focus:border-[var(--input)]"
            />
          ) : null}
        </div>

        <NewThreadComposer
          layout="document"
          focusRequest={focusRequest}
          placeholder="e.g. Fix the flaky login test in the web app"
          onSubmit={send}
          className="mt-2"
        />
        {error ? (
          <p role="alert" className="mt-2 px-1 text-xs text-[var(--destructive-text)]">
            {error}
          </p>
        ) : null}
        {lastSent ? (
          <JustSent
            sent={lastSent}
            routes={routes}
            threadById={threadById}
            projectName={projectName}
            onOpen={onOpen}
            onDismiss={() => setLastSent(null)}
          />
        ) : null}

        <Recent
          routes={routes.filter((r) => r.dispatcherThreadId !== lastSent?.dispatcherId)}
          threadById={threadById}
          now={now}
          onOpen={onOpen}
          projectName={projectName}
        />
      </div>
    </div>
  );
}
