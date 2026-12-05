import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { checkClaudeApi, readClaudeProfile } from "./claude-api.ts";
import { claudeHost } from "./contract.ts";

export default experimental_defineHostEntry({
  contract: claudeHost,
  handlers: {
    async apiStatus(_input, { signal }) { return checkClaudeApi(await readClaudeProfile(), signal); },
  },
});
