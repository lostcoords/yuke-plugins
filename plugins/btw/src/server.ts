import type { TextAnswer } from "yuke:ai";
import type { RoundBeforeEvent, ServerContext, SessionContext } from "yuke:plugins";
import type { ModelReference, SessionId } from "yuke:protocol";

import { History, type HistoryKey } from "./history.ts";
import type { State } from "./state.ts";

/** The latest round of a session: the model it used, and a way to ask beside it. */
export interface Round {
  readonly model: ModelReference;
  /** Ask `question` against the round without changing its prompt, tools, settings, or context. */
  readonly ask: (question: string, signal: AbortSignal) => Promise<TextAnswer>;
}

// Keep one native snapshot per session, not a reconstructed prompt or the turn's cancellation signal.
const rounds = new Map<SessionId, Round>();

let history: History;

export function apply(ctx: ServerContext): undefined {
  history = new History(ctx.dataDir);

  ctx.setRequestHandler("history.list", (id) => history.list((id as SessionId | null) ?? undefined));
  ctx.setRequestHandler("history.remove", (entry) => history.remove(entry as HistoryKey));
}

export function session(s: SessionContext): () => void {
  const remember = (event: RoundBeforeEvent): undefined => {
    if (!rounds.has(s.sessionId)) s.setClientState({ canAsk: true } satisfies State);

    rounds.set(s.sessionId, {
      model: s.settings.model,
      ask: (question, signal) =>
        event.sideRequest({
          prompt: [
            "This is a separate side question about the conversation above. The main task continues independently.",
            "Answer only this question. Do not continue the main task. Do not call tools or change files.",
            "",
            question,
          ].join("\n"),
          signal: AbortSignal.any([signal, s.signal]),
        }),
    });
  };

  s.addHook("round.before", remember);
  s.addHook("round.retry", remember);
  s.setRequestHandler("ask", (question, request) => answer(s, question as string, request.signal));

  return () => {
    rounds.delete(s.sessionId);
  };
}

/** The latest round of the session `sessionId`, or `undefined` before the first round of the session. */
export function latestRound(sessionId: SessionId): Round | undefined {
  return rounds.get(sessionId);
}

/** Ask `question` beside the latest round of `s`, save the answer, and return its text. */
async function answer(s: SessionContext, question: string, signal: AbortSignal): Promise<string> {
  const round = latestRound(s.sessionId);
  if (round === undefined) throw new Error("the session has no round yet");

  const result = await round.ask(question, signal);
  const text = result.text.trim() || "The model returned no text. No tool was executed.";
  const shown =
    result.finishReason === "stop"
      ? text
      : `${text}\n\n[Response ended: ${result.finishReason}. No tool was executed.]`;

  try {
    await history.save({ sessionId: s.sessionId, model: round.model, question, answer: shown });
  } catch (error) {
    if (!s.signal.aborted) s.notify("error", `The side answer was not saved: ${String(error)}`);
  }

  return shown;
}
