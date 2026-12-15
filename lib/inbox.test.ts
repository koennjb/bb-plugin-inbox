import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { prRefreshTargets, treePullRequests } from "./inbox.ts";

const thread = (id: string, environmentId?: string) =>
  ({ id, environment: environmentId ? { id: environmentId } : null }) as unknown as PluginSidebarThread;

test("a refresh re-reads every thread in the tree and each environment once", () => {
  assert.deepEqual(prRefreshTargets([thread("root", "env-a"), thread("child", "env-a"), thread("helper"), thread("other", "env-b")]), {
    threadIds: ["root", "child", "helper", "other"],
    environmentIds: ["env-a", "env-b"],
  });
});

test("bb's open PR in a merge queue reads as queued, after open PRs and before drafts", () => {
  const sources = {
    byThread: new Map([["root", [{ number: 1, title: "", state: "draft", url: "u1", repo: "r" }, { number: 3, title: "", state: "open", url: "u3", repo: "r" }]]]),
    byEnvironment: new Map([["env-a", { number: 2, title: "", state: "open", inMergeQueue: true, url: "u2" }]]),
  };
  assert.deepEqual(
    treePullRequests([thread("root", "env-a")], sources).map((pr) => [pr.number, pr.state]),
    [[3, "open"], [2, "queued"], [1, "draft"]],
  );
});
