import type { PluginComposerApi } from "@get-bb/plugin-sdk/app";

export async function applyComment(
  composer: Pick<PluginComposerApi, "insert" | "submit">,
  comment: string,
  sendImmediately: boolean,
  commit: (insert: () => void) => void,
): Promise<"added" | "sent" | "send-failed"> {
  // BB's send handler reads the draft from the committed composer render.
  commit(() => composer.insert(comment, { at: "end", block: true }));
  if (!sendImmediately) return "added";

  try {
    await composer.submit();
    return "sent";
  } catch {
    return "send-failed";
  }
}
