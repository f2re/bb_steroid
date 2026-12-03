import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./contract.ts";
import { changes, snapshot } from "./snapshot.ts";

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    snapshot: ({ root }, { signal }) => snapshot(root, signal),
    changes: ({ root, before }, { signal }) => changes(root, before, signal),
  },
});
