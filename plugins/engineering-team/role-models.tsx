import { useState } from "react";
import {
  experimental_Icon as Icon, experimental_ProviderModelPicker as ModelPicker,
  experimental_useAppPanel as usePanel, experimental_useRpcMutation as useMutation,
  experimental_useRpcQuery as useQuery,
} from "@get-bb/plugin-sdk/app";
import { api } from "./contract.ts";
import { defaultModels, solAuditModels, type RoleModels } from "./models.ts";
import { roles } from "./progress.ts";

export const newModelsTab = { id: "role-models", context: { kind: "thread" }, availability: "action" } as const;

export function NewThreadModelsButton() {
  const panel = usePanel();
  return <div className="et-new-team">
    <button type="button" onClick={() => panel.openTab({ tab: newModelsTab })}>
      <Icon name="Settings" aria-hidden="true" /> Модели команды
    </button>
  </div>;
}

export function RoleModelsEditor({ environmentId }: { environmentId?: string }) {
  const settings = useQuery({ contract: api, method: "models", input: {} });
  const { mutate, isPending } = useMutation({ contract: api, method: "saveModels" });
  const [draft, setDraft] = useState<RoleModels | null>(null);
  const [notice, setNotice] = useState("");
  const value = draft ?? settings.data;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(settings.data);
  const routing = environmentId ? { kind: "environment" as const, environmentId } : undefined;

  function edit(next: RoleModels) {
    setDraft(next);
    setNotice("");
  }

  async function save() {
    if (!value || !dirty || isPending) return;
    try {
      const saved = await mutate(value);
      setDraft(saved);
      await settings.refetch();
      setDraft(null);
      setNotice("Сохранено для следующих запусков.");
    } catch {
      setNotice("Не удалось обновить настройки BB. Попробуйте ещё раз.");
    }
  }

  if (settings.error) return <p role="alert">Не удалось загрузить модели команды.{" "}
    <button type="button" onClick={() => void settings.refetch().catch(() => {})}>Повторить</button></p>;
  if (!value) return <p role="status">Загружаем модели команды…</p>;
  return <div className="et-models">
    <p className="et-muted">Настройки общие для новых запусков команды. Модель обычного чата задаётся в его поле ввода.</p>
    <div className="et-model-presets" role="group" aria-label="Готовые наборы моделей">
      <button type="button" disabled={isPending} onClick={() => edit(defaultModels)}>Команда Gemini</button>
      <button type="button" disabled={isPending} onClick={() => edit({ ...value, auditor: solAuditModels.auditor })}>Аудитор GPT‑6.2 Sol</button>
    </div>
    {roles.map(({ id, label, icon }) => <div key={id} className="et-model-role" role="group" aria-label={label}>
      <span><Icon name={icon} aria-hidden="true" />{label}</span>
      <ModelPicker value={value[id]} routing={routing} align="end" disabled={isPending}
        onChange={({ providerId, model, reasoningLevel }) => edit({ ...value, [id]: { providerId, model, reasoningLevel } })} />
    </div>)}
    <div className="et-model-presets">
      <button type="button" disabled={!dirty || isPending} onClick={() => void save()}>{isPending ? "Сохраняем…" : "Сохранить модели"}</button>
      {dirty && <button type="button" disabled={isPending} onClick={() => { setDraft(null); setNotice(""); }}>Отменить</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
  </div>;
}
