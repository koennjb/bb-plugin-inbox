import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { prRefreshTargets } from "./inbox.ts";

const thread = (id: string, environmentId?: string) =>
  ({ id, environment: environmentId ? { id: environmentId } : null }) as unknown as PluginSidebarThread;

test("a refresh re-reads every thread in the tree and each environment once", () => {
  assert.deepEqual(prRefreshTargets([thread("root", "env-a"), thread("child", "env-a"), thread("helper"), thread("other", "env-b")]), {
    threadIds: ["root", "child", "helper", "other"],
    environmentIds: ["env-a", "env-b"],
  });
});
