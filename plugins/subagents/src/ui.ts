import { type ChatService, type ChatView, composerRows } from "yuke:chat";
import type { TuiContext } from "yuke:plugins";
import type { SessionId } from "yuke:protocol";
import { type CanvasStyle, strokeOf } from "yuke:tui";
import { type ListEntry, listRows, SHOWN } from "./list.ts";

/** A subagent in the list. A subagent that ended has no `stop`. */
interface Listed extends ListEntry {
  readonly id: SessionId;
  /** Stop its job. */
  readonly stop?: () => Promise<void>;
}

/** What the interface reads of the plugin. */
export interface UiSource {
  /** The running subagents of `parent`, oldest first. */
  readonly running: (parent: SessionId) => readonly Listed[];
  /** The session `session` when it is a subagent, with its label when its parent `parent` knows it. */
  readonly subagent: (
    session: SessionId,
    parent: SessionId | undefined,
  ) => { readonly label: string | undefined } | undefined;
  /** Whether any subagent runs. */
  readonly anyRunning: () => boolean;
  /** Open the dialog of the models. */
  readonly openModels: () => Promise<void>;
}

const HINT = "↑↓ move · enter show · x stop · esc close";

/** The id of the row of the parent. */
const MAIN = "main";

/** The cells before each row: the mark of the cursor or of the shown session, and a space. */
const MARK_CELLS = 2;

/**
 * Show the list of the subagents of the root below the composer: a row of the root, then a row per subagent. Keys move a
 * cursor on it, also while a subagent shows, and the list keeps the row of the cursor after it closes. Return the
 * function that draws them again.
 */
export function installUi(ctx: TuiContext, source: UiSource): () => void {
  const tui = ctx.tui;
  const chat: ChatService = ctx.get("chat");

  // The row of the cursor, by id, and its index for when that row goes. It stays after the list closes.
  let cursor: { parent: SessionId; id: SessionId; index: number } | undefined;
  let removeHint: (() => void) | undefined;
  let tick: (() => void) | undefined;

  /** The newest view of the chat. */
  let current: ChatView | undefined;
  /** Gives the list the keys of the composer of `current` until the remover runs. */
  let takeKeys: (() => () => void) | undefined;
  let returnKeys: (() => void) | undefined;

  /** The subagent rows of `view`: the running subagents of the root, and a shown subagent that ended. */
  const entriesOf = (view: ChatView): readonly Listed[] => {
    if (view.rootId === undefined) return [];
    const running: readonly Listed[] = source.running(view.rootId);
    const shown = view.sessionId;
    if (shown === undefined || shown === view.rootId || running.some((run) => run.id === shown)) return running;
    const subagent = source.subagent(shown, view.rootId);
    if (subagent === undefined) return running;
    const rows = [...running];
    // The row goes last, but within the rows that show.
    rows.splice(Math.min(rows.length, SHOWN - 1), 0, {
      id: shown,
      label: subagent.label ?? "Subagent",
      model: "",
      started: undefined,
    });
    return rows;
  };

  /** The ids of the rows that the cursor can reach: the root, and the subagents that show. */
  const idsOf = (view: ChatView, entries = entriesOf(view)): SessionId[] => {
    if (entries.length === 0 || view.rootId === undefined) return [];
    return [view.rootId, ...entries.slice(0, SHOWN).map((entry) => entry.id)];
  };

  /** Put the cursor on the row of its id, or on the row at its index when that row went. */
  const place = (view: ChatView): void => {
    if (cursor === undefined) return;
    const ids = idsOf(view);
    const at = ids.indexOf(cursor.id);
    cursor.index = at >= 0 ? at : Math.min(cursor.index, ids.length - 1);
    cursor.id = ids[cursor.index] ?? cursor.id;
  };

  /** Put the cursor on the row of the subagent that `view` shows. */
  const follow = (view: ChatView): void => {
    if (view.rootId === undefined || view.sessionId === undefined || view.sessionId === view.rootId) return;
    const index = idsOf(view).indexOf(view.sessionId);
    if (index >= 0) cursor = { parent: view.rootId, id: view.sessionId, index };
  };

  const focused = (): boolean => removeHint !== undefined;

  const close = (): void => {
    removeHint?.();
    removeHint = undefined;
    returnKeys?.();
    returnKeys = undefined;
    tui.requestFrame();
  };

  /** Give the list the keys. The cursor goes to its row, else to the first subagent. */
  const open = (view: ChatView): void => {
    const ids = idsOf(view);
    if (cursor?.parent !== view.rootId)
      cursor = { parent: view.rootId as SessionId, id: ids[1] as SessionId, index: 1 };
    place(view);
    removeHint ??= tui.status.set("subagents", { text: HINT, side: "left", order: 0 });
    returnKeys ??= takeKeys?.();
    tui.requestFrame();
  };

  const redraw = (): void => {
    tick?.();
    tick = undefined;
    if (focused() && current !== undefined) {
      if (idsOf(current).length === 0) close();
      else place(current);
    }
    tui.requestFrame();
    // The times of the list move each second.
    if (source.anyRunning()) tick = tui.addTimer(1000, redraw);
  };

  // The cursor follows a shown subagent, so the list opens on it, also after a return to the root.
  chat.addChangeListener(() => {
    if (current !== undefined) follow(current);
  });

  chat.addChildLabel((session) => {
    const subagent = source.subagent(session, current?.rootId);
    if (subagent === undefined) return undefined;
    return subagent.label === undefined ? "Subagent" : `Subagent: ${subagent.label}`;
  });

  tui.commands.add({
    name: "models",
    slash: "subagents:models",
    description: "Choose the models of subagents",
    run: () => source.openModels(),
  });

  // The list belongs to the root, so it stays while a subagent shows.
  chat.addComposerView("below", (_mount, view) => {
    const rowsAt = (width: number): { text: string; mark: string }[] => {
      const entries = entriesOf(view);
      if (entries.length === 0) return [];
      const ids = idsOf(view, entries);
      const texts = [MAIN, ...listRows(entries, width - MARK_CELLS, tui.now())];
      const shown = view.sessionId;
      const at = focused() && cursor !== undefined && cursor.parent === view.rootId ? cursor.index : undefined;
      return texts.map((text, index) => {
        const id = ids[index];
        const mark = index === at ? "›" : id === shown ? "●" : " ";
        return { text, mark };
      });
    };
    return {
      heightFor: (width) => rowsAt(width).length,
      draw: (canvas) => {
        const rows = rowsAt(canvas.width);
        const cursorAt = rows.findIndex((row) => row.mark === "›");
        const at = cursorAt >= 0 ? cursorAt : rows.findIndex((row) => row.mark === "●");
        // A short place scrolls, so the row of the cursor, else of the shown session, stays in sight.
        const first = Math.max(0, at - canvas.height + 1);
        for (const [line, row] of rows.slice(first, first + canvas.height).entries()) {
          const style: CanvasStyle =
            row.mark === "›" ? { fg: "accent", bold: true } : row.mark === "●" ? { fg: "accent" } : { dim: true };
          canvas.text(0, line, `${row.mark} ${row.text}`, style);
        }
      },
    };
  });

  chat.addComposerView("above", (_mount, view) =>
    composerRows(() => {
      const root = view.rootId;
      // A turn of the root shows its own working row, and a shown subagent shows its own transcript.
      const count = root === undefined || view.sessionId !== root || view.running ? 0 : source.running(root).length;
      if (count === 0) return [];
      return [{ text: `Waiting for ${count} ${count === 1 ? "subagent" : "subagents"}`, style: { dim: true } }];
    }),
  );

  /** Take the key `stroke` of `view` for the list. A key with no meaning here closes the list and goes on. */
  const listKey = (view: ChatView, stroke: string): boolean => {
    const child = view.sessionId !== view.rootId;
    // In a subagent, the composer is read-only, so Up and Down open the list and move from the shown row.
    if (!focused()) {
      if (!child || (stroke !== "up" && stroke !== "down") || idsOf(view).length === 0) return false;
      follow(view);
      open(view);
      return listKey(view, stroke);
    }
    // The chat can show another root, as after `chat.show`, and the list belongs to the old one.
    if (cursor === undefined || cursor.parent !== view.rootId) {
      close();
      return false;
    }
    const ids = idsOf(view);
    const id = ids[cursor.index];
    switch (stroke) {
      case "down":
        cursor.index = Math.min(cursor.index + 1, ids.length - 1);
        cursor.id = ids[cursor.index] ?? cursor.id;
        tui.requestFrame();
        return true;
      case "up":
        // The composer of the root is above the list.
        if (cursor.index === 0 && !child) close();
        cursor.index = Math.max(0, cursor.index - 1);
        cursor.id = ids[cursor.index] ?? cursor.id;
        tui.requestFrame();
        return true;
      case "enter":
        close();
        if (id !== undefined && id !== view.sessionId) {
          chat.show(id).catch((error: unknown) => ctx.notify("error", `the session did not open: ${String(error)}`));
        }
        return true;
      case "x": {
        const entry = entriesOf(view).find((candidate) => candidate.id === id);
        entry?.stop?.().catch((error: unknown) => ctx.notify("error", `the subagent did not stop: ${String(error)}`));
        return true;
      }
      case "esc":
        close();
        return true;
      default:
        close();
        return false;
    }
  };

  // A shown subagent gives its composer no key handler calls, so the keymap takes its keys. A dialog takes the context
  // of the chat. A question of the root takes the focus and the keys in its view, so the binding passes them on.
  for (const stroke of ["up", "down", "enter", "x", "esc"]) {
    tui.commands.add({
      name: `list-${stroke}`,
      enabled: () =>
        current !== undefined &&
        current.sessionId !== current.rootId &&
        tui.focusedView?.contexts?.includes("question") !== true &&
        (focused() || stroke === "up" || stroke === "down"),
      run: () => (current !== undefined && listKey(current, stroke) ? undefined : false),
    });
    tui.keys.add(stroke, `list-${stroke}`, { in: "chat" });
  }

  chat.addViewWatcher((view, signal) => {
    current = view;
    signal.addEventListener("abort", () => {
      // A stop of the plugin removes the hint itself, and its tui takes no more calls.
      if (!ctx.signal.aborted) close();
      if (current !== view) return;
      current = undefined;
      takeKeys = undefined;
    });
    const composer = view.composer;
    const extension = composer.extend(signal);
    // The newest handler of a phase runs first, so the open list wins over another plugin of the composer, such as vim.
    takeKeys = () => extension.addKeyHandler((event) => listKey(view, strokeOf(event)), "beforeKeymap");

    // This phase comes after the keymap, so a browse of older messages keeps its Down.
    extension.addKeyHandler((event) => {
      if (strokeOf(event) !== "down" || view.sessionId !== view.rootId || idsOf(view).length === 0) return false;
      if (composer.rows.point(composer.caret)?.row !== composer.rows.count - 1) return false;
      open(view);
      return true;
    });
  });

  return redraw;
}
