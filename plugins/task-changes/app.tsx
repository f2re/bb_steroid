import { useState } from "react";
import {
  definePluginApp, experimental_Diff as Diff, experimental_Icon as Icon, experimental_useRpcQuery,
  type ExperimentalMessageMetadataProps,
} from "@get-bb/plugin-sdk/app";
import { reportContract, type ReportFile } from "./contract.ts";
import { fileLabel } from "./file-label.ts";
import "./app.css";

const statuses = { added: "Добавлен", deleted: "Удалён", modified: "Изменён" };
const formatCount = new Intl.NumberFormat("ru");

function Explanation({ text }: { text: string }) {
  return text.split(/(`[^`\n]+`)/).map((part, index) =>
    index % 2 ? <code key={index} className="rounded bg-muted px-1 text-[0.9em]">{part.slice(1, -1)}</code> : part);
}

function LineCounts({ lines }: Pick<ReportFile, "lines">) {
  return lines ? (
    <span className="task-changes-counts" role="img" aria-label={`Добавлено ${lines.added}, удалено ${lines.deleted} строк`}>
      <span className="task-changes-positive">+{formatCount.format(lines.added)}</span>
      <span className="task-changes-negative">−{formatCount.format(lines.deleted)}</span>
    </span>
  ) : (
    <span className="task-changes-counts task-changes-unknown" title="Число изменённых строк недоступно" aria-label="Число изменённых строк недоступно">—</span>
  );
}

function ChangedFile({ file, comment }: { file: ReportFile; comment?: string }) {
  const [open, setOpen] = useState(false);
  const { name, folder } = fileLabel(file.path);
  return (
    <details className="task-changes-file" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="task-changes-file-row" title={file.path}>
        <Icon name="ChevronRight" className="task-changes-chevron" aria-hidden="true" />
        <span className="task-changes-location">
          <span className="task-changes-name" dir="auto">{name}</span>
          <span className="task-changes-folder" dir="ltr">{folder}</span>
        </span>
        <span className={`task-changes-status task-changes-${file.status}`}>{statuses[file.status]}</span>
        <LineCounts lines={file.lines} />
      </summary>
      {open && (
        <div className="min-w-0 space-y-2 px-1 pb-3">
          {comment && <p className="whitespace-pre-wrap text-sm"><Explanation text={comment} /></p>}
          {file.patch
            ? <Diff patch={file.patch} path={file.path} />
            : <p className="text-xs text-muted-foreground">Построчное сравнение недоступно.</p>}
        </div>
      )}
    </details>
  );
}

function ChangeSummary({ message }: ExperimentalMessageMetadataProps) {
  const { data } = experimental_useRpcQuery({
    contract: reportContract, method: "report", input: { threadId: message.threadId, messageId: message.id },
    enabled: message.role === "assistant" && !!message.turnId,
  });
  if (!data) return null;
  const comments = new Map(data.review?.comments.map(({ file, reason }) => [file, reason]));
  return (
    <section aria-label="Разбор изменений" className="task-changes-report my-2 min-w-0 w-full rounded-md border border-border px-3 py-2 text-sm">
      <header className="task-changes-heading">
        <span className="font-medium">Разбор изменений</span>
        {data.projectName && <span className="task-changes-project" title={data.projectName}>{data.projectName}</span>}
        <span className="task-changes-total" title="Файлов с правками" aria-label={`Файлов с правками ${data.files.length}`}>{formatCount.format(data.files.length)}</span>
      </header>
      <div role="status">
        {data.phase === "working" && <p className="text-muted-foreground">Готовится пояснение к правкам…</p>}
        {data.phase === "failed" && <p className="text-muted-foreground">Пояснение не загрузилось. Изменения доступны ниже.</p>}
      </div>
      {data.review && <p className="my-2 whitespace-pre-wrap"><Explanation text={data.review.summary} /></p>}
      {data.partial && <p className="my-2 text-xs text-muted-foreground">Часть изменений могла не попасть в разбор.</p>}
      <div className="mt-2">
        {data.files.map((file, index) => <ChangedFile key={file.path} file={file} comment={comments.get(index + 1)} />)}
      </div>
    </section>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_messageMetadata({ id: "task-changes", component: ChangeSummary });
});
