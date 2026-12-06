import { z } from "zod";

const selection = z.object({
  providerId: z.string().regex(/^[\w.-]{1,120}$/),
  model: z.string().min(1).max(240).refine(value => value.trim() === value && !/[\r\n\t]/.test(value)),
  reasoningLevel: z.string().regex(/^[\w.-]{1,80}$/),
});
export const roleModels = z.strictObject({
  orchestrator: selection,
  architect: selection,
  programmer: selection,
  auditor: selection,
});
export type RoleModels = z.infer<typeof roleModels>;
export type Role = keyof RoleModels;
export const roleLabels: Record<Role, string> = {
  orchestrator: "Оркестратор", architect: "Архитектор", programmer: "Программист", auditor: "Аудитор",
};
export const roleIds = ["orchestrator", "architect", "programmer", "auditor"] as const;
export const inheritedRoles = z.array(z.enum(roleIds)).max(roleIds.length);

const neon = { providerId: "antigravity-plus", model: "gemini-4-neon", reasoningLevel: "medium" };
const hydrogen = { ...neon, model: "gemini-4-hydrogen" };
const sol = { providerId: "codex", model: "gpt-6.2-sol", reasoningLevel: "medium" };
export const defaultModels: RoleModels = { orchestrator: neon, architect: neon, programmer: hydrogen, auditor: neon };
export const solAuditModels: RoleModels = { ...defaultModels, auditor: sol };

export function readRoleModels(value: string): RoleModels {
  return roleModels.parse(JSON.parse(value));
}

export function incompatibleRoles(models: RoleModels, mode: "implement" | "audit", permissionMode: string,
  providers: ReadonlyMap<string, readonly string[]>) {
  return roleIds.filter(role => (mode !== "audit" || role !== "programmer") &&
    providers.get(models[role].providerId)?.includes(permissionMode) === false);
}
