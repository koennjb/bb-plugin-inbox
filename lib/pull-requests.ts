// Reads pull requests from bb's bundled GitHub PR Status plugin
// (bb--github-pr-status). Its `pullRequests` method is keyed by environment
// id. The schemas below mirror only the fields this list draws and stay loose
// so new upstream fields don't break parsing.
import { z } from "zod";
import { experimental_useRpcKeyedQuery as useRpcKeyedQuery, useRealtime } from "@get-bb/plugin-sdk/app";
import { PRS_CHANGED, prsChangedSchema } from "./contract";

const pullRequestSchema = z.looseObject({
  number: z.number(),
  title: z.string(),
  state: z.string(), // "draft" | "open" | "merged" | "closed"
  /** bb's: an open PR waiting in a merge queue. */
  inMergeQueue: z.boolean().nullable().optional(),
  url: z.string(),
  additions: z.number().optional(),
  deletions: z.number().optional(),
  /** bb's: when the PR last changed on GitHub (ISO). */
  updatedAt: z.string().optional(),
});
export type PullRequest = z.infer<typeof pullRequestSchema>;

const rowSchema = z.union([
  z.looseObject({ outcome: z.literal("available"), pullRequest: pullRequestSchema }),
  z.looseObject({ outcome: z.string() }),
]);

const contract = {
  pullRequests: {
    input: z.object({ keys: z.array(z.string()).min(1).max(200) }),
    output: z.record(z.string(), rowSchema),
  },
} as const;

/** The PR Status plugin accepts at most 200 environment ids per read. */
const MAX_KEYS = 200;

/** PRs by environment id, for the given environments (most important first). */
export function usePullRequests(environmentIds: readonly string[]): ReadonlyMap<string, PullRequest> {
  const keys = environmentIds.slice(0, MAX_KEYS);
  const { data, refetchKeys } = useRpcKeyedQuery({
    pluginId: "bb--github-pr-status",
    contract,
    method: "pullRequests",
    keys,
    enabled: keys.length > 0,
  });
  // A refresh re-read these rows on the server; this view's cached copy doesn't know yet.
  useRealtime(PRS_CHANGED, (payload) => {
    const refreshed = prsChangedSchema.safeParse(payload);
    if (refreshed.success) void refetchKeys(refreshed.data.environmentIds.filter((id) => keys.includes(id)));
  });
  const result = new Map<string, PullRequest>();
  if (data) {
    for (const [id, row] of Object.entries(data)) {
      if (row && row.outcome === "available" && "pullRequest" in row) {
        result.set(id, row.pullRequest as PullRequest);
      }
    }
  }
  return result;
}

/** Icon and color for each PR state. Unknown states fall back to "open". */
export const STATE_STYLE: Readonly<Record<string, { icon: string; className: string; label: string }>> = {
  open: { icon: "GitPullRequest", className: "text-green-600 dark:text-green-500", label: "Open" },
  draft: { icon: "GitPullRequestDraft", className: "text-muted-foreground", label: "Draft" },
  merged: { icon: "GitMerge", className: "text-purple-600 dark:text-purple-400", label: "Merged" },
  closed: { icon: "GitPullRequestClosed", className: "text-red-600 dark:text-red-500", label: "Closed" },
};
