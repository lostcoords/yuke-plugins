import type { TuiContext } from "yuke:plugins";
import type { SessionId } from "yuke:protocol";

import type { HistoryList } from "./history.ts";
import { browseHistory, type HistorySource } from "./history-ui.ts";
import { openPanel } from "./panel.ts";
import { installStyles } from "./style.ts";

export function apply(ctx: TuiContext): undefined {
  const { tui, server } = ctx;

  installStyles(tui);

  const history: HistorySource = {
    list: async (sessionId) => (await server.request("history.list", sessionId)) as HistoryList,
    remove: async (entry) => {
      await server.request("history.remove", { sessionId: entry.sessionId, id: entry.id });
    },
  };

  const activeSessionId = (): SessionId | undefined => ctx.get("chat").sessionId();

  tui.commands.add({
    name: "ask",
    slash: "btw",
    argumentHint: "<question>",
    description: "Ask a parallel side question using the main round's cache",
    // A question without a round keeps its draft.
    run: (args) =>
      openPanel(ctx, history, activeSessionId(), typeof args === "string" ? args.trim() : "") ? undefined : false,
  });

  tui.commands.add({
    name: "history",
    slash: "btw:history",
    description: "Browse saved side answers",
    run: () => {
      const sessionId = activeSessionId();
      browseHistory(ctx, history, sessionId, (entry) => {
        openPanel(ctx, history, sessionId, entry);
      });
    },
  });

  tui.keys.add("ctrl+k b", "ask");
}
