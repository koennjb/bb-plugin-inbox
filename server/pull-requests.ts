// Every pull request a thread opened, not just the one for its current branch.
//
// bb's GitHub PR Status plugin tracks one PR per environment: whichever PR
// belongs to the branch the worktree is on now. A thread that opens several
// PRs from different branches only shows the last one there. So we read the
// thread's own events for GitHub PR links, keep only PRs a command of its own created (`gh pr create` printed the link),
// keep those in the project's repository, and ask GitHub for each one's state with
// the local `gh` login.
//
// Threads are scanned once, then only for new events after each turn.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { threadPullRequestSchema, type ThreadPullRequest } from "../lib/contract";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

const run = promisify(execFile);

const PR_URL = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/g;
const SCANS_KEY = "pr-scans-v4";
/** Commands that open a PR. */
const OPENS_PR = /\b(?:gh\s+pr\s+create|dev\s+pr\s+open)\b/;
const PAGE = 100; // bb's limit per request
/** Don't read more than this many events of one thread in one go. */
const MAX_PAGES = 300;
/** How long a PR's state is trusted before asking GitHub again. */
const FRESH_MS = 60_000;
const SETTLED_FRESH_MS = 30 * 60_000;
const PR_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { number title state isDraft isInMergeQueue url additions deletions }
  }
}`;

const scanSchema = z.object({
  seq: z.number(),
  urls: z.array(z.string()),
});
type Scan = z.infer<typeof scanSchema>;

/** "git@github.com:owner/name.git" or "https://github.com/owner/name" → "owner/name". */
function repoOf(remote: string | null | undefined): string | null {
  const match = remote?.match(/github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

export function createPullRequestTracker(bb: BbPluginApi, onChange: () => void) {
  const scans = new Map<string, Scan>();
  const states = new Map<string, { pr: ThreadPullRequest; at: number }>();
  const inflight = new Map<string, Promise<unknown>>();
  const repoByProject = new Map<string, string | null>();
  let loaded: Promise<void> | null = null;

  const load = () =>
    (loaded ??= (async () => {
      const saved = z.record(z.string(), scanSchema).safeParse(await bb.storage.kv.get(SCANS_KEY));
      if (saved.success) for (const [id, scan] of Object.entries(saved.data)) scans.set(id, scan);
    })());
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const saveSoon = () => {
    saveTimer ??= setTimeout(() => {
      saveTimer = null;
      void bb.storage.kv.set(SCANS_KEY, Object.fromEntries(scans));
    }, 2000);
  };

  /** Only one run of `task` per key at a time. */
  function once<T>(key: string, task: () => Promise<T>): Promise<T> {
    const running = inflight.get(key) as Promise<T> | undefined;
    if (running) return running;
    const next = task().finally(() => inflight.delete(key));
    inflight.set(key, next);
    return next;
  }

  async function projectRepo(projectId: string): Promise<string | null> {
    if (!repoByProject.has(projectId)) {
      const project = await bb.sdk.projects.get({ projectId }).catch(() => null);
      repoByProject.set(projectId, repoOf((project as { gitRemoteUrl?: string | null } | null)?.gitRemoteUrl));
    }
    return repoByProject.get(projectId) ?? null;
  }

  /** Read a thread's new events for PR links. Returns true when it found new ones. */
  function scan(threadId: string): Promise<boolean> {
    return once(`scan:${threadId}`, async () => {
      await load();
      const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
      if (!thread || !("projectId" in thread)) return false;
      const repo = await projectRepo(thread.projectId);
      const prev = scans.get(threadId) ?? { seq: 0, urls: [] };
      const urls = new Set(prev.urls);
      let seq = prev.seq;
      for (let page = 0; page < MAX_PAGES; page++) {
        const rows = await bb.sdk.threads.events.list({
          threadId,
          afterSeq: String(seq),
          limit: String(PAGE),
          order: "asc",
        });
        for (const row of rows) {
          seq = Math.max(seq, row.seq);
          // Only PRs this thread opened: links printed by a finished command
          // that opens PRs (`gh pr create`, or a wrapper like `dev pr open`).
          // Links in the command's own text (a prompt, a heredoc) or that it
          // merely read don't count.
          if (row.type !== "item/completed") continue;
          const item = (row.data as { item?: { type?: string; command?: unknown; aggregatedOutput?: unknown } }).item;
          if (item?.type !== "commandExecution" || !OPENS_PR.test(String(item.command ?? ""))) continue;
          for (const m of String(item.aggregatedOutput ?? "").matchAll(PR_URL)) {
            const rowRepo = `${m[1]}/${m[2]}`.toLowerCase();
            if (repo && rowRepo !== repo) continue;
            urls.add(`https://github.com/${m[1]}/${m[2]}/pull/${m[3]}`);
          }
        }
        if (rows.length < PAGE) break;
      }
      const found = urls.size > prev.urls.length;
      scans.set(threadId, { seq, urls: [...urls] });
      saveSoon();
      return found;
    });
  }

  /** A PR's current state from GitHub, cached unless `force`. */
  function status(url: string, force = false): Promise<ThreadPullRequest | null> {
    const cached = states.get(url);
    const settled = cached && (cached.pr.state === "merged" || cached.pr.state === "closed");
    if (!force && cached && Date.now() - cached.at < (settled ? SETTLED_FRESH_MS : FRESH_MS)) return Promise.resolve(cached.pr);
    return once(`pr:${url}`, async () => {
      const [, owner, name, number] = url.match(/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/) ?? [];
      try {
        // GraphQL, since only it says whether a PR is in a merge queue.
        const { stdout } = await run(
          "gh",
          [
            "api",
            "graphql",
            "-f",
            `query=${PR_QUERY}`,
            "-f",
            `owner=${owner}`,
            "-f",
            `name=${name}`,
            "-F",
            `number=${number}`,
            "--jq",
            ".data.repository.pullRequest",
          ],
          {
            timeout: 15_000,
            env: { ...process.env, PATH: `${process.env.PATH ?? ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin` },
          },
        );
        const raw = JSON.parse(stdout) as {
          number: number;
          title: string;
          state: "OPEN" | "CLOSED" | "MERGED";
          isDraft: boolean;
          isInMergeQueue: boolean;
          url: string;
          additions?: number;
          deletions?: number;
        };
        const pr: ThreadPullRequest = {
          number: raw.number,
          title: raw.title,
          state:
            raw.state === "MERGED"
              ? "merged"
              : raw.state === "CLOSED"
                ? "closed"
                : raw.isDraft
                  ? "draft"
                  : raw.isInMergeQueue
                    ? "queued"
                    : "open",
          url: raw.url,
          repo: `${owner}/${name}`,
          // RPC results can't carry undefined: leave out what GitHub didn't say.
          ...(typeof raw.additions === "number" ? { additions: raw.additions } : {}),
          ...(typeof raw.deletions === "number" ? { deletions: raw.deletions } : {}),
        };
        const changed = cached?.pr.state !== pr.state || cached?.pr.title !== pr.title;
        states.set(url, { pr, at: Date.now() });
        if (changed && cached) onChange();
        return pr;
      } catch (cause) {
        bb.log.warn(`gh pr ${url}: ${cause instanceof Error ? cause.message : String(cause)}`);
        return cached?.pr ?? null;
      }
    });
  }

  return {
    /** Re-scan a thread after it finishes a turn. */
    async onIdle(threadId: string) {
      if (await scan(threadId).catch(() => false)) onChange();
    },
    /**
     * Ask GitHub now, past the caches: you asked to refresh these threads.
     * Rescans them for PRs opened since and re-reads each PR (joining a read
     * already in flight). The caller tells open views to refetch.
     */
    async refresh(threadIds: readonly string[]) {
      await load();
      const ids = [...new Set(threadIds)];
      await Promise.all(ids.map((id) => scan(id).catch(() => false)));
      const urls = new Set(ids.flatMap((id) => scans.get(id)?.urls ?? []));
      await Promise.all([...urls].map((url) => status(url, true)));
    },
    /** PRs per thread, for the threads asked about (unscanned ones are scanned now). */
    async forThreads(threadIds: readonly string[]): Promise<Record<string, ThreadPullRequest[]>> {
      await load();
      const ids = [...new Set(threadIds)];
      // A few at a time: a first scan of a long thread reads many events.
      for (let i = 0; i < ids.length; i += 6) {
        await Promise.all(ids.slice(i, i + 6).map((id) => (scans.has(id) ? null : scan(id).catch((cause) => (bb.log.warn(`scan ${id}: ${String(cause)}`), false)))));
      }
      const out: Record<string, ThreadPullRequest[]> = {};
      await Promise.all(
        ids.map(async (id) => {
          const urls = scans.get(id)?.urls ?? [];
          if (!urls.length) return;
          const prs = (await Promise.all(urls.map((url) => status(url)))).filter((pr): pr is ThreadPullRequest => pr !== null);
          if (prs.length) out[id] = prs;
        }),
      );
      return out;
    },
  };
}
