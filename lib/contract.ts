// What the Inbox page's server and app share: schemas, the RPC contract
// and realtime event names. Kept free of server-only code (Node modules), so
// the app bundle can import it.
import { z } from "zod";
import { defineRpcContract } from "@get-bb/plugin-sdk";

/** The dispatcher's setup. An empty `instructions` means "use the default". */
export const dispatcherConfigSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  reasoningLevel: z.string().nullable(),
  instructions: z.string().max(50000),
});
export type DispatcherConfig = z.infer<typeof dispatcherConfigSchema>;

export const threadPullRequestSchema = z.object({
  number: z.number(),
  title: z.string(),
  /** "open" | "queued" (in a merge queue) | "draft" | "merged" | "closed" */
  state: z.string(),
  url: z.string(),
  /** owner/name */
  repo: z.string(),
  /** Lines added and removed, when GitHub reported them. */
  additions: z.number().optional(),
  deletions: z.number().optional(),
});
export type ThreadPullRequest = z.infer<typeof threadPullRequestSchema>;

export const routeSchema = z.object({
  dispatcherThreadId: z.string(),
  /** Threads this dispatcher started, in order. */
  workerThreadIds: z.array(z.string()),
  createdAt: z.number(),
  /** The workstream (bb thread section) the request was filed under; its workers join it. */
  sectionId: z.string().optional(),
});
export type Route = z.infer<typeof routeSchema>;

/** Thread id → when you marked it done (epoch ms). */
export const doneSchema = z.record(z.string(), z.number());
export type DoneMap = z.infer<typeof doneSchema>;

/** Thread id → when it wakes from a snooze (epoch ms). */
export const snoozedSchema = z.record(z.string(), z.number());
export type SnoozedMap = z.infer<typeof snoozedSchema>;

/** Workstream (bb thread section id) → when you closed it (epoch ms). */
export const closedSchema = z.record(z.string(), z.number());
export type ClosedMap = z.infer<typeof closedSchema>;

/** Workstream (bb thread section id) → when you pinned it (epoch ms). bb can't pin a section, so we keep this. */
export const pinnedSchema = z.record(z.string(), z.number());
export type PinnedMap = z.infer<typeof pinnedSchema>;

/** A short muted note another plugin attaches to a workstream (section id → note). */
export const sectionNotesSchema = z.record(z.string(), z.object({ text: z.string(), attention: z.boolean().optional() }));
export type SectionNotes = z.infer<typeof sectionNotesSchema>;
export type SectionNote = SectionNotes[string];

/** Notes by the source that set them. */
export const sectionNotesBySourceSchema = z.record(z.string(), sectionNotesSchema);
export type SectionNotesBySource = z.infer<typeof sectionNotesBySourceSchema>;

/** A file uploaded through bb's attachment pipeline (the SDK's `UploadedPromptAttachment`). */
export const attachmentSchema = z.object({
  type: z.enum(["localImage", "localFile"]),
  path: z.string(),
  name: z.string(),
  mimeType: z.string().optional(),
  sizeBytes: z.number().optional(),
  sourceProjectId: z.string().optional(),
});
export type Attachment = z.infer<typeof attachmentSchema>;

/** What the compose view sends: your words, plus an optional project and model override. */
export const dispatchInputSchema = z.object({
  text: z.string().trim().min(1).max(20000),
  /** A project you already know; the dispatcher still routes, but doesn't reconsider the project. */
  projectId: z.string().optional(),
  /** Skips the dispatcher: starts the work directly with this provider and model. */
  override: z
    .object({ providerId: z.string().min(1), model: z.string().min(1), reasoningLevel: z.string().nullable() })
    .optional(),
  /** Pasted or dropped files, already uploaded; they travel with the delegation. */
  attachments: z.array(attachmentSchema).max(10).default([]),
  /** File the work under a workstream: an existing one, or a new one by name. Without it the dispatcher decides. */
  workstream: z
    .union([z.object({ sectionId: z.string().min(1) }), z.object({ name: z.string().trim().min(1).max(200) })])
    .optional(),
});
export type DispatchInput = z.infer<typeof dispatchInputSchema>;

export const rpcContract = defineRpcContract({
  state: {
    input: z.null(),
    output: z.object({
      routes: z.array(routeSchema),
      done: doneSchema,
      closed: closedSchema,
      pinned: pinnedSchema,
      snoozed: snoozedSchema,
      notes: sectionNotesSchema,
      dispatcher: z.object({ providerId: z.string(), model: z.string() }),
    }),
  },
  /** The dispatcher's setup, for the settings section, plus the default instructions. */
  config: { input: z.null(), output: z.object({ config: dispatcherConfigSchema, defaultInstructions: z.string() }) },
  setConfig: { input: dispatcherConfigSchema.partial(), output: z.object({ config: dispatcherConfigSchema }) },
  /** Every PR each thread opened (from its own events), with its state on GitHub. */
  pullRequests: {
    input: z.object({ threadIds: z.array(z.string()).max(300) }),
    output: z.record(z.string(), z.array(threadPullRequestSchema)),
  },
  /**
   * Re-read these threads' PRs on GitHub now, past every cache: ours (by
   * thread) and bb's PR Status plugin (by environment). Resolves once both are
   * current, then publishes PRS_CHANGED with the environments.
   */
  refreshPullRequests: {
    input: z.object({ threadIds: z.array(z.string()).max(300), environmentIds: z.array(z.string()).max(300) }),
    output: z.object({ ok: z.literal(true) }),
  },
  /** The model each thread runs on now (its resolved execution options). Threads with none are left out. */
  models: {
    input: z.object({ threadIds: z.array(z.string()).max(200) }),
    output: z.record(z.string(), z.string()),
  },
  /** Mark a root thread done (it leaves "Needs you"), or reopen it. */
  setDone: { input: z.object({ threadId: z.string(), done: z.boolean() }), output: z.object({ ok: z.literal(true) }) },
  /** Snooze a root thread until a time (it leaves the inbox until then), or pass null to drop the snooze. Snoozing a done thread reopens it. */
  setSnoozed: {
    input: z.object({ threadId: z.string(), until: z.number().int().positive().nullable() }),
    output: z.object({ ok: z.literal(true) }),
  },
  /** Close a workstream (it leaves the workstream view until new work lands in it), or reopen it. */
  setClosed: { input: z.object({ sectionId: z.string(), closed: z.boolean() }), output: z.object({ ok: z.literal(true) }) },
  /** Pin a workstream to the top of the inbox, or unpin it. */
  /** Drop what we keep about a deleted workstream: its closed mark, pin and every note on it. */
  forgetWorkstream: { input: z.object({ sectionId: z.string() }), output: z.object({ ok: z.literal(true) }) },
  setPinned: { input: z.object({ sectionId: z.string(), pinned: z.boolean() }), output: z.object({ ok: z.literal(true) }) },
  /** Replaces every note this source set before. */
  setSectionNotes: {
    input: z.object({ source: z.string().min(1), notes: sectionNotesSchema }),
    output: z.object({ ok: z.literal(true) }),
  },
  dispatch: {
    input: dispatchInputSchema,
    output: z.object({ threadId: z.string() }),
  },
});

export const ROUTES_CHANGED = "routes-changed";
export const CONFIG_CHANGED = "config-changed";
/** Payload: null, or after a refresh `{ environmentIds }` whose bb PR rows were re-read. */
export const PRS_CHANGED = "prs-changed";
export const prsChangedSchema = z.object({ environmentIds: z.array(z.string()) });
