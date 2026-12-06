import type { PermissionConflict } from "./contract.ts";
import { roleLabels } from "./models.ts";

export function PermissionNotice({ conflict, disabled, onFallback }: {
  conflict: PermissionConflict;
  disabled: boolean;
  onFallback(): void;
}) {
  return <div className="et-permission-notice">
    <p role="status">
      <strong>Нужен выбор модели</strong>
      <span>Режим «{conflict.permissionMode}» несовместим с моделями ролей: {conflict.roles.map(role => roleLabels[role]).join(", ")}.</span>
      <span>Чтобы сохранить выбранные модели, используйте совместимый режим разрешений чата.</span>
    </p>
    <div className="et-permission-actions">
      <button className="et-team-launch" type="button" disabled={disabled} onClick={onFallback}>
        Запустить на модели чата
      </button>
      <span><code>{conflict.chatModel}</code> только для указанных ролей в этом запуске.</span>
    </div>
  </div>;
}
