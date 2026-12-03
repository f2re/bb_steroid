import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { historyContract } from "./contract.ts";
import { readGitHistory } from "./history.ts";

export default experimental_defineHostEntry({
  contract: historyContract,
  handlers: { history: ({ workspace, paths }, { signal }) => readGitHistory(workspace, paths, signal) },
});
