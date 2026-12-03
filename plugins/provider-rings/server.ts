import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { contract, providers, resourceList, resourceUsage, type Provider, type ProviderQuota } from "./contract.ts";
import { normalizeQuota } from "./quotas.ts";

const CACHE_MS = 55_000;
const MAX_HOSTS = 24;
type Snapshot = { hostName: string | null; providers: ProviderQuota[] };

function unavailable(provider: Provider, status: "unavailable" | "error" = "unavailable"): ProviderQuota {
  return { id: provider.id, agentId: provider.sources[0][1], status, observedAt: null, windows: [] };
}

export default function plugin(bb: BbPluginApi) {
  const lifecycle = new AbortController();
  const cache = new Map<string, { data: Promise<Snapshot>; expires: number }>();
  bb.onDispose(() => {
    lifecycle.abort();
    cache.clear();
  });

  async function providerQuota(provider: Provider, hostId: string): Promise<ProviderQuota> {
    let readFailed = false;
    for (const [pluginId, agentId] of provider.sources) {
      const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(12_000)]);
      try {
        const { resources } = await bb.sdk.plugins.callRpc({
          pluginId, method: "provider-usage.v1.listResources", input: {}, outputSchema: resourceList, signal,
        });
        const resource = resources.find((item) => item.providerId === agentId &&
          item.scope.kind === "host" && item.scope.hostId === hostId);
        if (!resource) continue;
        const result = await bb.sdk.plugins.callRpc({
          pluginId, method: "provider-usage.v1.getResource",
          input: { resourceId: resource.id, refresh: false }, outputSchema: resourceUsage, signal,
        });
        if (result.usage.status === "not_installed") continue;
        return normalizeQuota(provider, agentId, result);
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code !== "unknown_method" && code !== "not_found") readFailed = true;
      }
    }
    return unavailable(provider, readFailed ? "error" : "unavailable");
  }

  function readHost(hostId: string, hostName: string | null): Promise<Snapshot> {
    const existing = cache.get(hostId);
    if (existing && Date.now() < existing.expires) return existing.data;
    cache.delete(hostId);
    if (cache.size >= MAX_HOSTS) cache.delete(cache.keys().next().value!);
    const entry = { data: Promise.resolve<Snapshot>({ hostName, providers: [] }), expires: Infinity };
    entry.data = Promise.all(providers.map((provider) => providerQuota(provider, hostId)))
      .then((quotas) => ({ hostName, providers: quotas }))
      .finally(() => { entry.expires = Date.now() + CACHE_MS; });
    cache.set(hostId, entry);
    return entry.data;
  }

  bb.rpc.register(contract, {
    async quotas({ threadId }, { experimental_signal: signal }) {
      let hostId: string | null = null;
      if (threadId) {
        const thread = await bb.sdk.threads.get({ threadId, signal });
        if (thread.environmentId) {
          const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
          hostId = environment.hostId;
        }
      } else {
        hostId = (await bb.sdk.system.config({ signal })).primaryHostId;
      }
      if (!hostId) return { hostName: null, providers: providers.map((provider) => unavailable(provider)) };
      const host = await bb.sdk.hosts.get({ hostId, signal });
      return readHost(hostId, host.name);
    },
  });
}
