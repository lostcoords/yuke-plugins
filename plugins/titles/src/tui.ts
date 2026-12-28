import type { TuiContext } from "yuke:plugins";

import { type ModelSource, openModelDialog } from "./model-dialog.ts";
import type { SavedModels } from "./models.ts";

export async function apply(ctx: TuiContext): Promise<undefined> {
  const { tui, server } = ctx;

  const models: ModelSource = {
    read: async () => (await server.request("models.read")) as SavedModels,
    write: async (saved) => {
      await server.request("models.write", saved);
    },
    providers: async () => (await ctx.get("catalog").list()).providers,
  };

  tui.commands.add({
    name: "settings",
    slash: "titles:settings",
    description: "Choose session title models and their fallback order",
    run: () => openModelDialog(tui, models, (text) => ctx.notify("error", text)),
  });

  tui.commands.add({
    name: "regenerate",
    slash: "titles:regenerate",
    description: "Regenerate this session's title from its first message",
    run: async () => {
      const id = ctx.get("chat").sessionId();

      if (id === undefined) {
        ctx.notify("info", "Open a session before generating a title.");
        return;
      }

      await server.request("regenerate", id);
    },
  });

  try {
    if ((await models.read()).models.length === 0) {
      ctx.notify("info", "Choose a title model with titles:settings. Automatic titles stay off until then.");
    }
  } catch (error) {
    ctx.notify("error", `The title settings did not load: ${String(error)}`);
  }
}
