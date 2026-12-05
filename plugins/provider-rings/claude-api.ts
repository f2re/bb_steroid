import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";

const settingsSchema = z.object({ env: z.object({
  ANTHROPIC_BASE_URL: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_AUTH_TOKEN: z.string().optional(),
}) });
const modelsSchema = z.object({ data: z.array(z.object({ id: z.string().min(1) })).min(1) });
type Profile = { models: URL; headers: Record<string, string> };

export function profileFromSettings(value: unknown): Profile | null {
  const settings = settingsSchema.safeParse(value);
  if (!settings.success) return null;
  const { ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN } = settings.data.env;
  const token = ANTHROPIC_AUTH_TOKEN?.trim();
  const key = ANTHROPIC_API_KEY?.trim();
  if (!token && !key) return null;
  let models: URL;
  try { models = new URL(ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com"); } catch { return null; }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(models.hostname);
  if ((models.protocol !== "https:" && !(models.protocol === "http:" && loopback)) ||
      models.username || models.password || models.search || models.hash) return null;
  models.pathname = models.pathname.replace(/\/+$/, "").replace(/\/v1$/, "") + "/v1/models";
  models.searchParams.set("limit", "1");
  return { models, headers: {
    "anthropic-version": "2023-06-01",
    ...(token ? { authorization: "Bearer " + token } : { "x-api-key": key! }),
  } };
}

export async function readClaudeProfile() {
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  if (!isAbsolute(configDir)) return null;
  try { return profileFromSettings(JSON.parse(await readFile(join(configDir, "settings.json"), "utf8"))); }
  catch { return null; }
}

export async function checkClaudeApi(profile: Profile | null, signal: AbortSignal, request = fetch) {
  if (!profile) return "none" as const;
  try {
    const response = await request(profile.models, {
      headers: profile.headers, redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(3800)]),
    });
    if (response.ok) {
      return modelsSchema.safeParse(await response.json()).success ? "ready" as const : "unverified" as const;
    }
    await response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403) return "rejected" as const;
    if (response.status >= 500 || response.status === 429) return "unreachable" as const;
    return "unverified" as const;
  } catch {
    signal.throwIfAborted();
    return "unreachable" as const;
  }
}
