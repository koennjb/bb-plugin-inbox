// bb-plugin-inbox: an inbox for delegated work.
//
// You write what needs doing. The page starts a *dispatcher* thread on
// a cheap, fast model. The dispatcher picks the project, takes a short look,
// chooses a provider and model itself, and starts the work with bb's own
// `bb thread spawn`. No routing rules and no extra commands: the guidance is
// only the dispatcher's own instructions below.
//
// We link a dispatcher to the threads it starts from its final reply, which
// names them as @thread:<id> references, then hide and archive it: it's visible
// while it works (so the inbox can show it), and out of the way once it hands
// off (hidden from bb's active and archived lists). Its workers still link back
// to it, because a hidden thread stays addressable by id. The workers themselves
// get nothing from this plugin; the inbox reads bb's own thread state.
import { z } from "zod";
import type { BbPluginApi, NewThreadRequest } from "@get-bb/plugin-sdk";
import { createPullRequestTracker } from "./server/pull-requests";
import {
  DISPATCHER_DEFAULTS,
  resolveDispatcherConfig,
  type DispatcherCatalogs,
  type DispatcherConfigRepairReason,
  type DispatcherProviderCatalog,
} from "./lib/dispatcher";
import {
  closedSchema,
  pinnedSchema,
  CONFIG_CHANGED,
  dispatcherConfigSchema,
  doneSchema,
  snoozedSchema,
  PRS_CHANGED,
  ROUTES_CHANGED,
  routeSchema,
  rpcContract,
  sectionNotesBySourceSchema,
  type ClosedMap,
  type PinnedMap,
  type DispatchInput,
  type DispatcherConfig,
  type DoneMap,
  type SnoozedMap,
  type Route,
  type SectionNotes,
  type SectionNotesBySource,
} from "./lib/contract";

export type { DispatcherConfig, DoneMap, Route };

const CONFIG_KEY = "dispatcher-config";
const ROUTES_KEY = "dispatches";
const DONE_KEY = "done";
const SNOOZED_KEY = "snoozed";
const CLOSED_KEY = "closed-workstreams";
const PINNED_KEY = "pinned-workstreams";
const SECTION_NOTES_KEY = "section-notes";
/** Marks the one-time hide of dispatchers that handed off before we hid them. */
const HIDDEN_DISPATCHERS_KEY = "hidden-dispatchers-v1";
const KEEP_ROUTES = 500;

export const DEFAULT_DISPATCHER_INSTRUCTIONS = `## Dispatch workflow

You are a dispatcher in bb. The user's message is work to hand off to another agent, not work for you to do. Your end action should always be dispatching another thread. Never ask the user a question or leave a message as your final action.

1. Find where it belongs. \`bb project list\` shows the projects (each maps to a repository). Use the Personal project for work that isn't tied to a repository.
2. Take a short look so you understand the scope: the code, tickets, PRs or links it mentions. Don't edit files, commit or start implementing.
3. Choose who should do it. \`bb provider list\` shows the agent providers, and \`bb provider models <provider>\` shows each provider's models. Pick what fits the work.
4. Start it with \`bb thread spawn\` as a root thread (no --parent-self or --parent-thread), in that project, with --provider and --model and a self-contained prompt file: the user's request verbatim, then what you found. Use \`--new-environment worktree\` when the work will change code in a repository. If the work clearly splits into independent pieces, you may start more than one thread.
5. Reply with one short line per thread you started, naming each as @thread:<id>, then stop.

If you can't tell what the user wants or where it belongs, ask them one short question instead of guessing.

Prefer dispatching with full permission mode.

## Model guidance

Generally we have three buckets of models small, medium, large. Lately we have been preferring these models for each bucket:

Small: DeepSeek Flash 4.1 (fireworks-ai/accounts/fireworks/routers/deepseek-v4p1-flash-1214-us)
Medium: Sonnet 5.5
Large: Opus 5.5

When you think work will need some designing or planning, we should start with a bigger model. When you think things are relatively straightforward, need some light investigation and then implementation, generally that's a medium choice. And if things are just straightforward changes, we should optimize for speed and cost and go with a small model. Generally we want to push towards smaller models because of speed.

If the user asks for a specific model or provider though, you should respect that.`;

type PromptPart = NewThreadRequest["input"][number];

/**
 * The composer's prompt, as the dispatcher gets it. Skill and command pills
 * become plain text: they name the worker's skills, which the dispatcher's own
 * provider may not have. Notes for the dispatcher follow as one more part.
 */
function dispatcherInput(input: readonly PromptPart[], notes: readonly string[]): PromptPart[] {
  const commands: string[] = [];
  const parts = input.map((part) => {
    if (part.type !== "text") return part;
    const mentions = part.mentions.filter((m) => {
      if (m.resource.kind !== "command") return true;
      commands.push(`${m.resource.trigger}${m.resource.name}`);
      return false;
    });
    return { ...part, mentions };
  });
  const allNotes = [
    ...(commands.length > 0
      ? [`The user invoked ${commands.join(", ")}. Keep ${commands.length > 1 ? "them" : "it"}, as written, at the start of the worker's prompt.`]
      : []),
    ...notes,
  ];
  if (allNotes.length === 0) return parts;
  return [...parts, { type: "text", text: allNotes.map((n) => `---\n${n}`).join("\n\n"), mentions: [] }];
}

export default async function plugin(bb: BbPluginApi) {
  // Check the saved dispatcher against bb's live provider catalogs. A model
  // that disappeared (like the old default) is replaced with the current
  // default or another valid model, while a choice that still exists stays.
  async function providerCatalog(
    providerId: string,
    providers: Awaited<ReturnType<typeof bb.sdk.providers.list>>,
  ): Promise<DispatcherProviderCatalog | null> {
    const info = providers.find((p) => p.id === providerId);
    if (!info) return { providerId, exists: false, available: false, models: [] };
    if (!info.available) return { providerId, exists: true, available: false, models: [] };
    try {
      const result = await bb.sdk.providers.models({ providerId });
      const models = [...result.models, ...result.selectedOnlyModels].map((m) => ({
        id: m.id,
        model: m.model,
        isDefault: m.isDefault,
      }));
      return {
        providerId,
        exists: true,
        available: !(result.modelLoadError && result.modelLoadError.providerId === providerId),
        models,
      };
    } catch (cause) {
      bb.log.warn(`read models for ${providerId}: ${cause}`);
      return null;
    }
  }

  async function repairConfig(
    config: DispatcherConfig,
  ): Promise<{ config: DispatcherConfig; reason: DispatcherConfigRepairReason | null }> {
    try {
      const providers = await bb.sdk.providers.list();
      const providerIds = [...new Set([config.providerId, DISPATCHER_DEFAULTS.providerId])];
      const loaded = await Promise.all(
        providerIds.map(async (id) => [id, await providerCatalog(id, providers)] as const),
      );
      const catalogs: DispatcherCatalogs = Object.fromEntries(loaded);
      const resolved = resolveDispatcherConfig(config, catalogs);
      return { config: resolved.config, reason: resolved.reason };
    } catch (cause) {
      bb.log.warn(`validate dispatcher config: ${cause}`);
      return { config, reason: null };
    }
  }

  // The dispatcher's setup lives in plugin storage and is edited in our own
  // settings section (app.tsx), which uses bb's provider/model picker. The
  // first run copies anything set through the old declarative settings.
  const storedConfig = dispatcherConfigSchema.safeParse(await bb.storage.kv.get(CONFIG_KEY));
  const savedConfig: DispatcherConfig = storedConfig.success
    ? storedConfig.data
    : { ...DISPATCHER_DEFAULTS, instructions: "" };
  const migrated = await repairConfig(savedConfig);
  let current: DispatcherConfig = migrated.config;
  if (!storedConfig.success || migrated.reason) {
    if (migrated.reason) {
      bb.log.info(
        `dispatcher model ${savedConfig.providerId}/${savedConfig.model} is no longer available (${migrated.reason}); using ${current.providerId}/${current.model}`,
      );
    }
    await bb.storage.kv.set(CONFIG_KEY, current);
  }
  async function saveConfig(next: DispatcherConfig) {
    current = next;
    await bb.storage.kv.set(CONFIG_KEY, current);
    bb.realtime.publish(CONFIG_CHANGED, null);
    bb.realtime.publish(ROUTES_CHANGED, null);
  }
  async function ensureConfigCurrent(): Promise<DispatcherConfig> {
    const { config, reason } = await repairConfig(current);
    if (reason) {
      bb.log.info(
        `dispatcher model ${current.providerId}/${current.model} is no longer available (${reason}); using ${config.providerId}/${config.model}`,
      );
      await saveConfig(config);
    }
    return current;
  }

  const routes = new Map<string, Route>();
  const saved = z.array(routeSchema).safeParse(await bb.storage.kv.get(ROUTES_KEY));
  if (saved.success) for (const route of saved.data) routes.set(route.dispatcherThreadId, route);

  async function save(route: Route) {
    routes.set(route.dispatcherThreadId, route);
    const all = [...routes.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, KEEP_ROUTES);
    await bb.storage.kv.set(ROUTES_KEY, all);
    bb.realtime.publish(ROUTES_CHANGED, null);
  }

  // Done is something you decide, not something we infer. Kept per root thread.
  // Nothing seeds it: a thread is done only after you mark it done, so the
  // inbox never moves work out from under you on its own.
  const done: DoneMap = doneSchema.catch({}).parse((await bb.storage.kv.get(DONE_KEY)) ?? {});
  async function saveDone() {
    await bb.storage.kv.set(DONE_KEY, done);
    bb.realtime.publish(ROUTES_CHANGED, null);
  }

  // Snoozed: a root thread and the time it wakes. Yours to set, kept until you
  // act on the thread. Done and snoozed never hold at once, so each clears the other.
  const snoozed: SnoozedMap = snoozedSchema.catch({}).parse((await bb.storage.kv.get(SNOOZED_KEY)) ?? {});
  async function saveSnoozed() {
    await bb.storage.kv.set(SNOOZED_KEY, snoozed);
    bb.realtime.publish(ROUTES_CHANGED, null);
  }

  // Workstreams are bb's own thread sections; all we add is that you can
  // close one, and pin one (bb can't pin a section). Closing is yours to do,
  // like done: the inbox offers it once a workstream's threads are all done,
  // but never closes one for you.
  const closed: ClosedMap = closedSchema.catch({}).parse((await bb.storage.kv.get(CLOSED_KEY)) ?? {});
  async function saveClosed() {
    await bb.storage.kv.set(CLOSED_KEY, closed);
    bb.realtime.publish(ROUTES_CHANGED, null);
  }
  const pinned: PinnedMap = pinnedSchema.catch({}).parse((await bb.storage.kv.get(PINNED_KEY)) ?? {});
  async function savePinned() {
    await bb.storage.kv.set(PINNED_KEY, pinned);
    bb.realtime.publish(ROUTES_CHANGED, null);
  }

  // Short notes another plugin attaches to workstream headings. Kept by source,
  // so a source can replace its own notes without touching another's.
  const notesBySource: SectionNotesBySource = sectionNotesBySourceSchema
    .catch({})
    .parse((await bb.storage.kv.get(SECTION_NOTES_KEY)) ?? {});
  async function saveSectionNotes() {
    await bb.storage.kv.set(SECTION_NOTES_KEY, notesBySource);
    bb.realtime.publish(ROUTES_CHANGED, null);
  }

  /** The section a dispatch files its work under: an existing one, or one made (or found) by name. */
  async function resolveWorkstream(input: DispatchInput["workstream"]) {
    if (!input) return null;
    const sections = await bb.sdk.threadSections.list();
    if ("sectionId" in input) {
      const section = sections.find((s) => s.id === input.sectionId);
      if (!section) throw new Error("That workstream no longer exists.");
      return section;
    }
    const name = input.name.trim();
    return sections.find((s) => s.name.toLowerCase() === name.toLowerCase()) ?? (await bb.sdk.threadSections.create({ name }));
  }

  // One-time backfill: dispatchers that handed off before we hid them are still
  // visible in bb's active and archived lists. Hide those once; later unhiding
  // one on purpose sticks.
  if (!(await bb.storage.kv.get(HIDDEN_DISPATCHERS_KEY))) {
    void (async () => {
      const ids = [...routes.values()].filter((r) => r.workerThreadIds.length > 0).map((r) => r.dispatcherThreadId);
      for (let i = 0; i < ids.length; i += 200) {
        const threads = await bb.sdk.threads
          .list({ threadIds: ids.slice(i, i + 200), archived: true, includeHidden: true, limit: 200 })
          .catch(() => []);
        for (const thread of threads) {
          if (thread.visibility === "hidden") continue;
          await bb.sdk.threads
            .update({ threadId: thread.id, visibility: "hidden" })
            .catch((cause) => bb.log.warn(`hide ${thread.id}: ${cause}`));
        }
      }
      await bb.storage.kv.set(HIDDEN_DISPATCHERS_KEY, Date.now());
    })();
  }

  let personalProjectId: string | null = null;
  async function personalProject(): Promise<string> {
    if (personalProjectId) return personalProjectId;
    const projects = await bb.sdk.projects.list({ includePersonal: true });
    const personal = projects.find((p) => p.kind === "personal");
    if (!personal) throw new Error("bb has no Personal project to run the dispatcher in.");
    return (personalProjectId = personal.id);
  }

  // Only dispatchers get instructions from this plugin.
  bb.agents.configure((ctx) =>
    ctx.pluginMetadata.workflow === "dispatcher"
      ? { tools: [], skills: [], instructions: current.instructions.trim() || DEFAULT_DISPATCHER_INSTRUCTIONS }
      : { tools: [], skills: [] },
  );

  // A dispatcher's last reply names the threads it started as @thread:<id>
  // references (bb's own way to point at a thread). When it goes idle, link them.
  const pullRequests = createPullRequestTracker(bb, () => bb.realtime.publish(PRS_CHANGED, null));

  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    void pullRequests.onIdle(thread.id);
    const route = routes.get(thread.id);
    if (!route || !lastAssistantText) return;
    const started = [...lastAssistantText.matchAll(/@thread:(thr_[a-z0-9]+)/g)].map((m) => m[1]!);
    const fresh = [...new Set(started)].filter((id) => id !== thread.id && !route.workerThreadIds.includes(id));
    if (!fresh.length) return; // No hand-off: it's asking you something, so it stays in the inbox.
    await save({ ...route, workerThreadIds: [...route.workerThreadIds, ...fresh] });
    // A request filed under a workstream: its workers join it, unless the
    // dispatcher already put one somewhere (or sent the work to a thread that has a home).
    if (route.sectionId) {
      const workers = await bb.sdk.threads.list({ threadIds: fresh, includeHidden: true, limit: fresh.length }).catch(() => []);
      for (const worker of workers) {
        if (worker.sectionId || worker.parentThreadId) continue;
        await bb.sdk.threads
          .update({ threadId: worker.id, sectionId: route.sectionId })
          .catch((cause) => bb.log.warn(`file ${worker.id} under ${route.sectionId}: ${cause}`));
      }
    }
    // Handed off: hide the dispatcher, then archive it, so it leaves bb's lists
    // (both active and archived) while staying addressable by id. Its workers
    // link back to it from their thread view, and a hidden thread's chat opens.
    await bb.sdk.threads
      .update({ threadId: thread.id, visibility: "hidden" })
      .catch((cause) => bb.log.warn(`hide ${thread.id}: ${cause}`));
    await bb.sdk.threads.archive({ threadId: thread.id }).catch((cause) => bb.log.warn(`archive ${thread.id}: ${cause}`));
  });

  bb.rpc.register(rpcContract, {
    state: async () => ({
      routes: [...routes.values()],
      done,
      snoozed,
      closed,
      pinned,
      notes: Object.values(notesBySource).reduce<SectionNotes>((all, notes) => ({ ...all, ...notes }), {}),
      dispatcher: { providerId: current.providerId, model: current.model },
    }),
    pullRequests: async ({ threadIds }) => pullRequests.forThreads(threadIds),
    refreshPullRequests: async ({ threadIds, environmentIds }) => {
      await Promise.all([
        pullRequests.refresh(threadIds),
        // bb's PR Status plugin caches a merged PR for an hour; its `refresh` re-reads one environment's PR now.
        ...environmentIds.map((environmentId) =>
          bb.sdk.plugins
            .callRpc({
              pluginId: "bb--github-pr-status",
              method: "refresh",
              input: { environmentId },
              outputSchema: z.unknown(),
              signal: AbortSignal.timeout(20_000),
            })
            .catch((cause) => bb.log.warn(`refresh PR of ${environmentId}: ${cause}`)),
        ),
      ]);
      // Open views hold their own copy of bb's rows: name the environments so they read them again.
      bb.realtime.publish(PRS_CHANGED, { environmentIds });
      return { ok: true as const };
    },
    models: async ({ threadIds }) => {
      const out: Record<string, string> = {};
      await Promise.all(
        threadIds.map(async (threadId) => {
          const options = await bb.sdk.threads.defaultExecutionOptions({ threadId }).catch(() => null);
          if (options) out[threadId] = options.model;
        }),
      );
      return out;
    },
    config: async () => ({
      config: await ensureConfigCurrent(),
      defaultInstructions: DEFAULT_DISPATCHER_INSTRUCTIONS,
    }),
    setConfig: async (patch) => {
      const next = dispatcherConfigSchema.parse({ ...current, ...patch });
      const { config } = await repairConfig(next);
      await saveConfig(config);
      return { config: current };
    },
    setDone: async ({ threadId, done: isDone }) => {
      if (isDone) done[threadId] = Date.now();
      else delete done[threadId];
      await saveDone();
      if (isDone && threadId in snoozed) {
        delete snoozed[threadId];
        await saveSnoozed();
      }
      return { ok: true as const };
    },
    setSnoozed: async ({ threadId, until }) => {
      if (until === null) delete snoozed[threadId];
      else snoozed[threadId] = until;
      await saveSnoozed();
      if (until !== null && threadId in done) {
        delete done[threadId];
        await saveDone();
      }
      return { ok: true as const };
    },
    setClosed: async ({ sectionId, closed: isClosed }) => {
      if (isClosed) closed[sectionId] = Date.now();
      else delete closed[sectionId];
      await saveClosed();
      return { ok: true as const };
    },
    forgetWorkstream: async ({ sectionId }) => {
      delete closed[sectionId];
      delete pinned[sectionId];
      for (const notes of Object.values(notesBySource)) delete notes[sectionId];
      await Promise.all([saveClosed(), savePinned(), saveSectionNotes()]);
      return { ok: true as const };
    },
    setPinned: async ({ sectionId, pinned: isPinned }) => {
      if (isPinned) pinned[sectionId] = Date.now();
      else delete pinned[sectionId];
      await savePinned();
      return { ok: true as const };
    },
    setSectionNotes: async ({ source, notes }) => {
      notesBySource[source] = notes;
      await saveSectionNotes();
      return { ok: true as const };
    },
    dispatch: async ({ mode, request, workstream }) => {
      const section = await resolveWorkstream(workstream);
      // A direct start is an ordinary root thread: bb's thread list already
      // shows it in the inbox, so there is no dispatcher and no route to record.
      if (mode === "start") {
        const thread = await bb.sdk.threads.spawn({
          ...request,
          visibility: "visible",
          ...(section ? { sectionId: section.id } : {}),
        });
        return { threadId: thread.id };
      }
      const notes: string[] = [];
      if (section) {
        notes.push(`The user filed this under the "${section.name}" workstream (section ${section.id}). Use it and don't reconsider the workstream.`);
      }
      // The worker starts in a project only the dispatcher knows, so the files must be handed on by path.
      const files = request.input.flatMap((p) =>
        p.type === "localImage" ? [`--image ${p.path}`] : p.type === "localFile" ? [`--file ${p.path}`] : [],
      );
      if (files.length > 0) notes.push(`The user attached: ${files.join(", ")}`);
      const dispatcher = await ensureConfigCurrent();
      const thread = await bb.sdk.threads.spawn({
        projectId: await personalProject(),
        environment: { type: "project-default" },
        providerId: dispatcher.providerId,
        model: dispatcher.model,
        ...(dispatcher.reasoningLevel ? { reasoningLevel: dispatcher.reasoningLevel } : {}),
        permissionMode: "full",
        // Visible, so bb's thread list (and our inbox) see it while it works.
        visibility: "visible",
        input: dispatcherInput(request.input, notes),
        pluginMetadata: { workflow: "dispatcher" },
      });
      await save({
        dispatcherThreadId: thread.id,
        workerThreadIds: [],
        createdAt: Date.now(),
        ...(section ? { sectionId: section.id } : {}),
      });
      return { threadId: thread.id };
    },
  });
}
