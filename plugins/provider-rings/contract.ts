import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const QUOTA_REFRESH_MS = 10 * 60_000;

export const providers = [
  { id: "codex", name: "Codex", sources: [["provider-codex", "codex"]] },
  {
    id: "antigravity",
    name: "Antigravity",
    sources: [
      ["antigravity-plus", "antigravity-plus"],
      ["bb-antigravity-usage", "acp-antigravity"],
      ["provider-acp", "acp-antigravity"],
    ],
  },
  { id: "claude", name: "Claude Code", sources: [["provider-claude-code", "claude-code"]] },
] as const;
export type Provider = typeof providers[number];

export const resourceList = z.object({
  resources: z.array(z.object({
    id: z.string(),
    providerId: z.string(),
    scope: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("host"), hostId: z.string(), hostName: z.string() }),
      z.object({ kind: z.literal("shared") }),
    ]),
  })),
});
export const limitKind = z.enum(["five-hour", "daily", "weekly", "custom"]);
export const resourceUsage = z.object({
  observedAt: z.number().nullable(),
  usage: z.object({
    status: z.enum(["ok", "not_installed", "unauthenticated", "expired", "error"]),
    windows: z.array(z.object({
      id: z.string(),
      kind: limitKind.catch("custom"),
      label: z.string(),
      usedPercent: z.number().nonnegative(),
      resetsAt: z.string().nullable(),
      model: z.string().nullable(),
    })).optional(),
  }),
});
export type ResourceUsage = z.infer<typeof resourceUsage>;

const quotaWindow = z.object({
  id: z.string(),
  kind: limitKind,
  label: z.string(),
  remaining: z.number().min(0).max(100),
  resetsAt: z.string().nullable(),
  model: z.string().nullable(),
});
export type QuotaWindow = z.infer<typeof quotaWindow>;

const providerQuota = z.object({
  id: z.enum(["codex", "antigravity", "claude"]),
  agentId: z.string(),
  status: z.enum(["ready", "unavailable", "unauthenticated", "expired", "no_limits", "error",
    "api_ready", "api_unverified", "api_rejected", "api_unreachable"]),
  observedAt: z.number().nullable(),
  windows: z.array(quotaWindow),
});

export const claudeApiStatus = z.enum(["none", "ready", "unverified", "rejected", "unreachable"]);
export const claudeHost = defineRpcContract({
  apiStatus: { input: z.object({}), output: claudeApiStatus },
});
export type ProviderQuota = z.infer<typeof providerQuota>;

export const contract = defineRpcContract({
  quotas: {
    input: z.object({ threadId: z.string().min(1).max(160).nullable() }),
    output: z.object({
      hostName: z.string().nullable(),
      providers: z.array(providerQuota),
      refreshing: z.boolean(),
      refreshAfterMs: z.number().nonnegative(),
    }),
  },
});
