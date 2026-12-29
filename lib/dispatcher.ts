// The dispatcher's model selection. Kept pure so the rules are easy to test:
//
// - The defaults name a model that exists in the live `acp-opencode` catalog.
//   We pin the December DeepSeek Flash release
//   (`.../routers/deepseek-v4p1-flash-1214-us`) rather than the rolling base
//   alias: the base alias does not resolve to the cheaper December build, and
//   the dated US router is the standard tier (not priority or spot).
// - A saved config keeps the user's explicit provider, model and reasoning
//   level as long as that model is still offered. If the model (or the whole
//   provider) has disappeared from the live catalog, use the current default
//   for the default provider, or another valid model from the same provider,
//   instead of letting `thread.start` fail. If the catalog cannot be loaded,
//   leave the saved config alone so an outage never overwrites a good choice.
import type { DispatcherConfig } from "./contract.ts";

export const DISPATCHER_DEFAULTS = {
  providerId: "acp-opencode",
  model: "fireworks-ai/accounts/fireworks/routers/deepseek-v4p1-flash-1214-us",
  reasoningLevel: null,
} as const satisfies Pick<DispatcherConfig, "providerId" | "model" | "reasoningLevel">;

export interface DispatcherDefaults {
  readonly providerId: string;
  readonly model: string;
}

/** One model as bb's provider catalog reports it. */
export interface DispatcherModelOption {
  id: string;
  model: string;
  isDefault?: boolean | null;
}

/** One provider's live model catalog. */
export interface DispatcherProviderCatalog {
  providerId: string;
  /** False when bb no longer knows this provider id. */
  exists: boolean;
  /** False when bb could not load the catalog (signed out, missing binary, timeout, …). */
  available: boolean;
  models: readonly DispatcherModelOption[];
}

export type DispatcherCatalogs = Readonly<Record<string, DispatcherProviderCatalog | null | undefined>>;

export type DispatcherConfigRepairReason = "stale-provider" | "stale-model";

export interface DispatcherConfigResolution {
  config: DispatcherConfig;
  changed: boolean;
  /** Why the saved selection was replaced, or null when it was kept as is. */
  reason: DispatcherConfigRepairReason | null;
}

function modelValue(entry: DispatcherModelOption): string {
  return entry.model || entry.id;
}

/** The canonical model string a catalog entry matches, if any. */
function canonicalModel(catalog: DispatcherProviderCatalog, model: string): string | null {
  const match =
    catalog.models.find((entry) => entry.model === model) ?? catalog.models.find((entry) => entry.id === model);
  return match ? modelValue(match) : null;
}

/** A valid model to select from a loaded catalog: the configured default when its provider is the default one, else the provider's default, else its first model. */
function pickModel(catalog: DispatcherProviderCatalog, defaults: DispatcherDefaults): string | null {
  const options = catalog.models.filter((entry) => Boolean(modelValue(entry)));
  if (options.length === 0) return null;
  if (catalog.providerId === defaults.providerId) {
    const preferred = options.find((entry) => entry.model === defaults.model || entry.id === defaults.model);
    if (preferred) return modelValue(preferred);
  }
  const fallback = options.find((entry) => entry.isDefault) ?? options[0]!;
  return modelValue(fallback);
}

function loaded(catalog: DispatcherProviderCatalog | null | undefined): catalog is DispatcherProviderCatalog {
  return !!catalog && catalog.exists && catalog.available;
}

/**
 * Decide whether a saved dispatcher config can still run, and if not, replace
 * its provider and/or model with something valid from the live catalogs.
 * Instructions and reasoning level are always kept.
 */
export function resolveDispatcherConfig(
  config: DispatcherConfig,
  catalogs: DispatcherCatalogs,
  defaults: DispatcherDefaults = DISPATCHER_DEFAULTS,
): DispatcherConfigResolution {
  const providerCatalog = catalogs[config.providerId];

  if (loaded(providerCatalog)) {
    const canonical = canonicalModel(providerCatalog, config.model);
    if (canonical !== null) {
      if (canonical === config.model) return { config, changed: false, reason: null };
      return { config: { ...config, model: canonical }, changed: true, reason: "stale-model" };
    }
    const replacement = pickModel(providerCatalog, defaults);
    if (replacement !== null) {
      return { config: { ...config, model: replacement }, changed: true, reason: "stale-model" };
    }
  }

  // The provider exists but its catalog could not be read: don't discard a
  // selection we simply cannot check right now.
  if (providerCatalog && providerCatalog.exists && !providerCatalog.available) {
    return { config, changed: false, reason: null };
  }
  // No catalog lookup happened at all: leave the config untouched.
  if (providerCatalog === null || providerCatalog === undefined) {
    return { config, changed: false, reason: null };
  }

  // The provider is gone, or it exists but offers no models at all. Fall back
  // to the default provider's live default (or another of its models).
  const reason: DispatcherConfigRepairReason = providerCatalog.exists ? "stale-model" : "stale-provider";
  const defaultCatalog = catalogs[defaults.providerId];
  if (loaded(defaultCatalog)) {
    const replacement = pickModel(defaultCatalog, defaults);
    if (replacement !== null) {
      return {
        config: { ...config, providerId: defaults.providerId, model: replacement },
        changed: true,
        reason,
      };
    }
  }
  return { config, changed: false, reason: null };
}
