import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { claudeHost, contract, providers, resourceList, resourceUsage, type Provider, type ProviderQuota } from "./contract.ts";
import { normalizeQuota } from "./quotas.ts";

const CACHE_MS = 55_000;
const MAX_HOSTS = 24;
type Snapshot = { hostName: string | null; providers: ProviderQuota[] };

function unavailable(provider: Provider, status: "unavailable" | "error" = "unavailable"): ProviderQuota {
  return { id: provider.id, agentId: provider.sources[0][1], status, observedAt: null, windows: [] };
}

export default function plugin(bb: BbPluginApi) {
  const lifecycle = new AbortController();
  const host = bb.hosts.experimental_client({ contract: claudeHost });
  const cache = new Map<string, { data: Promise<Snapshot>; expires: number }>();
  const probes = new Map<string, { expires: number; result: Promise<typeof claudeHost.apiStatus.output._output> }>();
  bb.onDispose(() => {
    lifecycle.abort();
    cache.clear();
    probes.clear();
  });
  const probeSignal = () => AbortSignal.any([lifecycle.signal, AbortSignal.timeout(4500)]);

  function claudeStatus(hostId: string) {
    const current = probes.get(hostId);
    if (current && current.expires > Date.now()) return current.result;
    const result = host.call("apiStatus", {}, { hostId, signal: probeSignal() }).catch(() => "none" as const);
    if (probes.size >= MAX_HOSTS && !probes.has(hostId)) probes.delete(probes.keys().next().value!);
    probes.set(hostId, { expires: Date.now() + CACHE_MS, result });
    return result;
  }

  // BB only accepts a health contribution from a registered environment resolver.
  // Claude already loads the host settings; forwarding secrets would enter diagnostics.
  bb.providers.experimental_contributeEnv("claude-code", () => []);
  bb.providers.experimental_contributeEnvHealth("claude-code", async ({ hostId }) =>
    await claudeStatus(hostId) === "ready"
      ? { label: "Claude API", statusMessage: "Подключено через настроенный API Claude." }
      : null);

  async function providerQuota(provider: Provider, hostId: string): Promise<ProviderQuota> {
    if (provider.id === "claude") {
      const api = await claudeStatus(hostId);
      if (api !== "none") {
        return { id: provider.id, agentId: provider.sources[0][1], status: `api_${api}`, observedAt: Date.now(), windows: [] };
      }
    }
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
