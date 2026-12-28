import { test } from "node:test";
import assert from "node:assert/strict";
import type { DispatcherConfig } from "./contract.ts";
import {
  DISPATCHER_DEFAULTS,
  resolveDispatcherConfig,
  type DispatcherProviderCatalog,
} from "./dispatcher.ts";

const OLD_MODEL = "fireworks-ai/accounts/fireworks/models/deepseek-v4p1-flash";
const DEFAULT_MODEL = DISPATCHER_DEFAULTS.model;
const base: DispatcherConfig = {
  providerId: DISPATCHER_DEFAULTS.providerId,
  model: OLD_MODEL,
  reasoningLevel: "high",
  instructions: "custom instructions",
};

const catalog = (
  providerId: string,
  models: string[],
  extra: Partial<DispatcherProviderCatalog> = {},
): DispatcherProviderCatalog => ({
  providerId,
  exists: true,
  available: true,
  models: models.map((model) => ({ id: model, model, isDefault: false })),
  ...extra,
});

const opencode = (models: string[] = [DEFAULT_MODEL], extra: Partial<DispatcherProviderCatalog> = {}) =>
  catalog(DISPATCHER_DEFAULTS.providerId, models, extra);

test("a saved selection still in the live catalog is kept untouched", () => {
  const config: DispatcherConfig = {
    providerId: "claude-code",
    model: "claude-opus-5-6",
    reasoningLevel: "high",
    instructions: "mine",
  };
  const catalogs = {
    "claude-code": catalog("claude-code", ["claude-opus-5-6", "claude-sonnet-5-6"], { models: [
      { id: "claude-opus-5-6", model: "claude-opus-5-6", isDefault: true },
      { id: "claude-sonnet-5-6", model: "claude-sonnet-5-6", isDefault: false },
    ] }),
    [DISPATCHER_DEFAULTS.providerId]: opencode(),
  };
  const resolved = resolveDispatcherConfig(config, catalogs);
  assert.equal(resolved.changed, false);
  assert.equal(resolved.reason, null);
  assert.equal(resolved.config, config);
});

test("the old removed default model is repaired to the current default", () => {
  const resolved = resolveDispatcherConfig(base, {
    [DISPATCHER_DEFAULTS.providerId]: opencode(),
  });
  assert.equal(resolved.changed, true);
  assert.equal(resolved.reason, "stale-model");
  assert.equal(resolved.config.providerId, DISPATCHER_DEFAULTS.providerId);
  assert.equal(resolved.config.model, DEFAULT_MODEL);
  // Everything the user set beyond the model survives the migration.
  assert.equal(resolved.config.reasoningLevel, "high");
  assert.equal(resolved.config.instructions, "custom instructions");
});

test("a stale model on the default provider prefers the current default over its isDefault/first entry", () => {
  const resolved = resolveDispatcherConfig(base, {
    [DISPATCHER_DEFAULTS.providerId]: catalog(DISPATCHER_DEFAULTS.providerId, ["glm-5p3-us", DEFAULT_MODEL], {
      models: [
        { id: "glm-5p3-us", model: "glm-5p3-us", isDefault: true },
        { id: DEFAULT_MODEL, model: DEFAULT_MODEL, isDefault: false },
      ],
    }),
  });
  assert.equal(resolved.config.model, DEFAULT_MODEL);
});

test("if the default model is missing too, use the provider's default model, then its first", () => {
  const withDefault = resolveDispatcherConfig(base, {
    [DISPATCHER_DEFAULTS.providerId]: catalog(DISPATCHER_DEFAULTS.providerId, ["first", "provider-default"], {
      models: [
        { id: "first", model: "first", isDefault: false },
        { id: "provider-default", model: "provider-default", isDefault: true },
      ],
    }),
  });
  assert.equal(withDefault.config.model, "provider-default");
  assert.equal(withDefault.changed, true);

  const firstOnly = resolveDispatcherConfig(base, {
    [DISPATCHER_DEFAULTS.providerId]: catalog(DISPATCHER_DEFAULTS.providerId, ["first", "second"]),
  });
  assert.equal(firstOnly.config.model, "first");
});

test("a stale model on another provider stays on that provider and picks a valid model there", () => {
  const config: DispatcherConfig = {
    ...base,
    providerId: "claude-code",
    model: "claude-removed",
  };
  const resolved = resolveDispatcherConfig(config, {
    "claude-code": catalog("claude-code", ["sonnet", "opus"], {
      models: [
        { id: "sonnet", model: "sonnet", isDefault: false },
        { id: "opus", model: "opus", isDefault: true },
      ],
    }),
    [DISPATCHER_DEFAULTS.providerId]: opencode(),
  });
  assert.equal(resolved.changed, true);
  assert.equal(resolved.reason, "stale-model");
  assert.equal(resolved.config.providerId, "claude-code");
  assert.equal(resolved.config.model, "opus");
});

test("a model matched by catalog id is canonicalized to its model string", () => {
  const config: DispatcherConfig = { ...base, providerId: "p", model: "legacy-id" };
  const resolved = resolveDispatcherConfig(config, {
    p: catalog("p", ["real-model"], {
      models: [{ id: "legacy-id", model: "real-model", isDefault: false }],
    }),
    [DISPATCHER_DEFAULTS.providerId]: opencode(),
  });
  assert.equal(resolved.changed, true);
  assert.equal(resolved.config.model, "real-model");
});

test("a provider that no longer exists falls back to the default provider and model", () => {
  const config: DispatcherConfig = { ...base, providerId: "removed-provider", model: "old-model" };
  const resolved = resolveDispatcherConfig(config, {
    "removed-provider": { providerId: "removed-provider", exists: false, available: false, models: [] },
    [DISPATCHER_DEFAULTS.providerId]: opencode(),
  });
  assert.equal(resolved.changed, true);
  assert.equal(resolved.reason, "stale-provider");
  assert.equal(resolved.config.providerId, DISPATCHER_DEFAULTS.providerId);
  assert.equal(resolved.config.model, DEFAULT_MODEL);
  assert.equal(resolved.config.instructions, "custom instructions");
});

test("a missing provider without a usable default catalog is left untouched", () => {
  const config: DispatcherConfig = { ...base, providerId: "removed-provider", model: "old-model" };
  const resolved = resolveDispatcherConfig(config, {
    "removed-provider": { providerId: "removed-provider", exists: false, available: false, models: [] },
  });
  assert.equal(resolved.changed, false);
  assert.equal(resolved.config, config);
});

test("an unreadable or unavailable catalog leaves the saved selection untouched", () => {
  const unavailable = resolveDispatcherConfig(base, {
    [DISPATCHER_DEFAULTS.providerId]: opencode([DEFAULT_MODEL], { available: false }),
  });
  assert.equal(unavailable.changed, false);
  assert.equal(unavailable.config, base);

  const unknown = resolveDispatcherConfig(base, {
    [DISPATCHER_DEFAULTS.providerId]: null,
  });
  assert.equal(unknown.changed, false);
  assert.equal(unknown.config, base);
});

test("an empty provider catalog falls back to the default provider", () => {
  const config: DispatcherConfig = { ...base, providerId: "claude-code", model: "gone" };
  const resolved = resolveDispatcherConfig(config, {
    "claude-code": catalog("claude-code", []),
    [DISPATCHER_DEFAULTS.providerId]: opencode(),
  });
  assert.equal(resolved.changed, true);
  assert.equal(resolved.reason, "stale-model");
  assert.equal(resolved.config.providerId, DISPATCHER_DEFAULTS.providerId);
  assert.equal(resolved.config.model, DEFAULT_MODEL);
});
