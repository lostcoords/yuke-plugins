import type { TuiContext } from "yuke:plugins";
import type { SessionId } from "yuke:protocol";
import { type ModelSource, openModelDialog } from "./model-dialog.ts";
import type { SavedModels } from "./models.ts";
import type { State } from "./state.ts";
import { installUi } from "./ui.ts";

export function apply(ctx: TuiContext): undefined {
  const { tui, server } = ctx;
  const stateOf = (session: SessionId): State | undefined => server.state(session) as State | undefined;
  const subagentsOf = (parent: SessionId) => {
    const state = stateOf(parent);
    return state?.kind === "parent" ? state.subagents : [];
  };

  /** The start of each run on the clock of `tui.now`. The server gives a time of its own clock. */
  const starts = new Map<SessionId, number>();
  /** The parents with a run. */
  const busy = new Set<SessionId>();

  const models: ModelSource = {
    read: async () => (await server.request("models.read")) as SavedModels,
    write: async (saved) => {
      await server.request("models.write", saved);
    },
    providers: async () => (await ctx.get("catalog").list()).providers,
  };

  const redraw = installUi(ctx, {
    running: (parent) =>
      subagentsOf(parent)
        .filter((subagent) => subagent.startedAt !== undefined)
        .map((subagent) => ({
          id: subagent.id,
          label: subagent.label,
          model: subagent.model,
          started: starts.get(subagent.id) ?? tui.now(),
          stop: async () => {
            await server.request("stop", subagent.id, { sessionId: parent });
          },
        })),
    anyRunning: () => busy.size > 0,
    subagent: (session, parent) => {
      const known = parent === undefined ? undefined : subagentsOf(parent).find((subagent) => subagent.id === session);
      if (known !== undefined) return { label: known.label };
      return stateOf(session)?.kind === "subagent" ? { label: undefined } : undefined;
    },
    openModels: () => openModelDialog(tui, models, (text) => ctx.notify("error", text)),
  });

  server.addStateListener((session) => {
    let runs = false;
    for (const subagent of subagentsOf(session)) {
      if (subagent.startedAt === undefined) starts.delete(subagent.id);
      else {
        runs = true;
        if (!starts.has(subagent.id)) starts.set(subagent.id, tui.now() - Math.max(0, Date.now() - subagent.startedAt));
      }
    }
    if (runs) busy.add(session);
    else busy.delete(session);
    redraw();
  });
}
