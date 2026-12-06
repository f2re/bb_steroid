import { boundary, rolePrompts } from "./prompts.ts";
import type { Role, RoleModels } from "./models.ts";

export const workflowName = "engineering-team";
const schemaText = { type: "string", maxLength: 1500 };
const evidenceList = { type: "array", maxItems: 12, items: schemaText };
const object = (fields: Record<string, object>) => ({
  type: "object", additionalProperties: false, properties: fields, required: Object.keys(fields),
});
const coordination = object({ decision: schemaText, rationale: schemaText });
const architecture = object({ decision: schemaText, rationale: schemaText, scope: evidenceList, criteria: evidenceList,
  assignment: schemaText, baseline: evidenceList, blocker: schemaText });
const implementation = object({ result: schemaText, rationale: schemaText, files: evidenceList, checks: evidenceList, blocker: schemaText });
const checks = { type: "array", maxItems: 12, items: object({
  criterion: { type: "integer", minimum: 0, maximum: 12 },
  check: { type: "string", maxLength: 320 }, status: { enum: ["passed", "failed", "not_run"] }, evidence: schemaText,
}) };
const audit = object({ verdict: { enum: ["accepted", "needs_changes", "blocked"] }, rationale: schemaText, findings: evidenceList, checks });
const meta = {
  name: workflowName, description: "Архитектор ставит задачу, программист реализует, независимый аудитор принимает.",
  phases: [
    { title: "Оркестрация", detail: "Цель, ограничения и приоритет проверки" },
    { title: "Архитектура", detail: "Границы и условия приёмки" },
    { title: "Реализация", detail: "Изменения и проверки автора" },
    { title: "Приёмка", detail: "Независимый вердикт по готовой работе" },
    { title: "Исправление", detail: "Одна передача замечаний на исправление" },
    { title: "Повторная приёмка", detail: "Проверка устранения замечаний" },
  ],
  inputSchema: object({ task: { type: "string", minLength: 1, maxLength: 6000 }, mode: { enum: ["implement", "audit"] } }),
};
export function createWorkflowSource(models: RoleModels, mode: "implement" | "audit" = "implement", inherited: readonly Role[] = []) {
  // BB requires literal provider, model and reasoning values in each agent call.
  const dispatch = (Object.keys(rolePrompts) as Role[]).map((role) => {
    const { providerId, model, reasoningLevel } = models[role];
    const options = inherited.includes(role) || (mode === "audit" && role === "programmer") ? "" :
      `,provider:${JSON.stringify(providerId)},model:${JSON.stringify(model)},reasoningLevel:${JSON.stringify(reasoningLevel)}`;
    return `${role}: (prompt, label, phase, schema) => agent(prompt, {label:label,phase:phase,schema:schema${options}})`;
  }).join(",\n");
  return `export const meta = ${JSON.stringify(meta)};
const roles = ${JSON.stringify(rolePrompts)};
const schemas = ${JSON.stringify({ coordination, architecture, implementation, audit })};
const rule = ${JSON.stringify(boundary)};
const dispatch = {${dispatch}};
const task = { request: args.task, mode: args.mode };
function block(name, value) {
  const json = JSON.stringify(value).replace(/[<>]/g, char => String.fromCharCode(92) + "u00" + char.charCodeAt(0).toString(16));
  return "<" + name + ">" + json + "</" + name + ">";
}
function worker(role, title, phaseTitle, schema, instruction, evidence) {
  const prompt = [rule, roles[role], instruction, block("USER_REQUEST", task), block("HANDOFF", evidence)].join("\\n\\n");
  return dispatch[role](prompt, title, phaseTitle, schema);
}
phase("Оркестрация");
const brief = await worker("orchestrator", "Оркестратор", "Оркестрация", schemas.coordination,
  "Prepare a brief for the architect within the selected mode.", {});
phase("Архитектура");
const plan = await worker("architect", "Архитектор", "Архитектура", schemas.architecture,
  args.mode === "audit" ? "Define how to audit the current changes. Do not propose implementation work." : "Plan implementation.",
  { brief: brief?.decision ?? "" });
if (!plan || plan.blocker || !plan.criteria.length || !plan.criteria.every(item => item.trim()) ||
    (args.mode === "implement" && (!plan.assignment.trim() || !plan.scope.some(item => item.trim())))) {
  return { verdict: "blocked", rationale: plan?.blocker || "Архитектор не передал поручение или критерии приёмки." };
}
const criteria = plan.criteria.map((expected, index) => ({ id: index + 1, expected }));
const scope = { scope: plan.scope, baseline: plan.baseline, criteria };
let implementation = null;
if (args.mode === "implement") {
  log("Оркестратор передал поручение архитектора программисту.");
  phase("Реализация");
  implementation = await worker("programmer", "Программист", "Реализация", schemas.implementation,
    "Implement the verified assignment within the user request.", { ...scope, assignment: plan.assignment });
  if (!implementation || implementation.blocker) return { verdict: "blocked", rationale: implementation?.blocker || "Результат реализации не получен." };
}
log("Оркестратор передал результат независимому аудитору.");
phase("Приёмка");
let audit = await worker("auditor", "Аудитор", "Приёмка", schemas.audit,
  "Inspect and verify the actual changes.", { ...scope, pathsToInspect: implementation?.files ?? [] });
const hasEvidence = (check) => check.check.trim() && check.evidence.trim();
const inRange = (check) => check.criterion >= 0 && check.criterion <= criteria.length;
const evidencedChanges = (review) => review?.verdict === "needs_changes" && review.rationale.trim() &&
  review.findings.length > 0 && review.findings.every(finding => finding.trim()) &&
  review.checks.every(inRange) && review.checks.some(check => check.status === "failed" && hasEvidence(check));
if (evidencedChanges(audit) && args.mode === "implement" && budget().maxAgentCalls >= 6) {
  log("Оркестратор вернул подтверждённые замечания программисту.");
  phase("Исправление");
  const repair = await worker("programmer", "Программист · исправление", "Исправление", schemas.implementation,
    "Verify and fix only the findings that are within the original user request.", { ...scope, findings: audit.findings });
  if (!repair || repair.blocker) return { verdict: "blocked", rationale: repair?.blocker || "Исправление не подтверждено.", findings: audit.findings };
  phase("Повторная приёмка");
  audit = await worker("auditor", "Аудитор · повторно", "Повторная приёмка", schemas.audit,
    "Verify the repair and rerun the checks needed to cover every original criterion.", { ...scope, findings: audit.findings, pathsToInspect: repair.files });
}
if (!audit || !audit.rationale.trim() || !audit.checks.every(inRange) ||
    (audit.verdict === "needs_changes" && !evidencedChanges(audit)) ||
    (audit.verdict === "accepted" && (audit.findings.length || audit.checks.some(check => check.status === "failed") ||
      !criteria.every(({ id }) => audit.checks.some(check => check.criterion === id && check.status === "passed" && hasEvidence(check)))))) {
  return { verdict: "blocked", rationale: "У приёмки нет согласованного вердикта или подтверждений проверки." };
}
return { verdict: audit.verdict, rationale: audit.rationale, findings: audit.findings, checks: audit.checks };
`;
}
