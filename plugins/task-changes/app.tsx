import { useState } from "react";
import {
  definePluginApp, experimental_Diff as Diff, experimental_useRpcQuery,
  type ExperimentalMessageMetadataProps,
} from "@get-bb/plugin-sdk/app";
import { reportContract, type FileChange } from "./contract.ts";

const statuses = { added: "Добавлен", deleted: "Удалён", modified: "Изменён" };

function Explanation({ text }: { text: string }) {
  return text.split(/(`[^`\n]+`)/).map((part, index) =>
    index % 2 ? <code key={index} className="rounded bg-muted px-1 text-[0.9em]">{part.slice(1, -1)}</code> : part);
}

function ChangedFile({ file, comment }: { file: FileChange; comment?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="border-t border-border/60" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer rounded px-1 py-2 hover:bg-muted/50 focus-visible:outline-2">
        <span className="break-all font-mono text-xs">{file.path}</span>
        <span className="ml-2 text-xs text-muted-foreground">{statuses[file.status]}</span>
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
    <section aria-label="Разбор изменений" className="my-2 min-w-0 w-full rounded-md border border-border px-3 py-2 text-sm">
      <div role="status">
        <p className="font-medium">Разбор изменений</p>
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
