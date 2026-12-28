import type { TuiContext } from "yuke:plugins";
import type { SessionId } from "yuke:protocol";
import { Picker } from "yuke:tui";

import type { HistoryEntry, HistoryList } from "./history.ts";

/** The saved answers of the server part. */
export interface HistorySource {
  /** The answers of `sessionId`, or of every session without one. */
  readonly list: (sessionId: SessionId | undefined) => Promise<HistoryList>;
  readonly remove: (entry: HistoryEntry) => Promise<void>;
}

export function browseHistory(
  ctx: TuiContext,
  history: HistorySource,
  sessionId: SessionId | undefined,
  openEntry: (entry: HistoryEntry) => void,
): void {
  const tui = ctx.tui;
  let allSessions = sessionId === undefined;
  let entries: readonly HistoryEntry[] | undefined;
  let loadVersion = 0;

  const picker = new Picker<HistoryEntry>({
    items: [],
    id: (entry) => entry.id,
    label: (entry) => entry.question.replaceAll(/\s+/g, " "),
    detail: (entry) => {
      const model = `${entry.model.provider}/${entry.model.model}`;
      return allSessions ? `${model} · ${entry.sessionId.slice(0, 8)}` : model;
    },
    rank: (query, items) => {
      const search = query.toLowerCase();
      return items
        .filter((entry) => `${entry.question}\n${entry.answer}`.toLowerCase().includes(search))
        .map((entry) => ({ item: entry }));
    },
    onChoose: (entry) => {
      dialog.close();
      openEntry(entry);
    },
    onCancel: () => dialog.close(),
  });

  const dialog = tui.dialog({
    title: () => {
      const scope = allSessions ? "all sessions" : "this session";
      const status = entries === undefined ? "Loading… · " : entries.length === 0 ? "No saved answers · " : "";
      return `btw history · ${status}${scope}`;
    },
    body: picker,
    keys: [
      { key: "enter", label: "open", when: () => picker.selectedItem !== undefined, run: () => picker.choose() },
      {
        key: "tab",
        label: "scope",
        when: () => sessionId !== undefined,
        run: () => {
          allSessions = !allSessions;
          void load();
        },
      },
      {
        key: "ctrl+d",
        label: "delete",
        when: () => picker.selectedItem !== undefined,
        run: () => {
          if (picker.selectedItem !== undefined) void remove([picker.selectedItem]);
        },
      },
      {
        key: "ctrl+x",
        label: "clear",
        when: () => entries !== undefined && entries.length > 0,
        run: () => void remove(entries ?? []),
      },
      { key: "ctrl+c", label: "close", run: () => dialog.close() },
    ],
  });

  const load = async (first = false): Promise<void> => {
    const version = ++loadVersion;
    entries = undefined;
    picker.setItems([]);
    tui.requestFrame();

    try {
      const result = await history.list(allSessions ? undefined : sessionId);
      if (dialog.signal.aborted || version !== loadVersion) return;
      if (first && !allSessions && result.entries.length === 0) {
        // A session without answers, such as the new session of a start, shows the answers of all sessions.
        allSessions = true;
        return load();
      }

      entries = result.entries;
      picker.setItems(entries);

      if (result.warnings.length > 0) {
        ctx.notify("warn", `Some history could not be read:\n${result.warnings.join("\n")}`);
      }

      tui.requestFrame();
    } catch (error) {
      if (dialog.signal.aborted || version !== loadVersion) return;

      dialog.close();
      ctx.notify("error", `History could not be read: ${String(error)}`);
    }
  };

  const remove = async (targets: readonly HistoryEntry[]): Promise<void> => {
    if (targets.length === 0) return;
    const scope = allSessions ? "across sessions" : "from this session";
    // A deletion asks for a typed word, so a stray Enter deletes nothing.
    const typed = await tui.prompt({
      title: `Delete ${targets.length} saved answer(s) ${scope}?`,
      placeholder: "Type DELETE to confirm",
      signal: dialog.signal,
      onSubmit: (text) => {
        if (text !== "DELETE") throw new Error("type DELETE to confirm");
      },
    });
    if (typed !== undefined) await deleteEntries(targets);
  };

  const deleteEntries = async (targets: readonly HistoryEntry[]): Promise<void> => {
    try {
      await Promise.all(targets.map((entry) => history.remove(entry)));
    } catch (error) {
      ctx.notify("error", `History could not be deleted: ${String(error)}`);
    }

    // Reload even after a partial failure, so the picker reflects what is still on disk.
    await load();
  };

  void load(true);
}
