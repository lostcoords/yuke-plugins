import type { SessionContext } from "yuke:plugins";
import { env } from "yuke:process";

const rexNote =
  "You run in a Rex terminal. $REX_BLOCK names your pane, and rex commands act on its session. " +
  "Use the rex skill to open tabs, split panes, run commands, and read other terminals.";

/** Adds a short note about Rex to the system prompt. */
export function session(s: SessionContext): undefined {
  if (!env.get("REX_BLOCK")) return undefined;
  s.addHook("prompt.build", (event) => ({ sections: { ...event.sections, rex: rexNote } }));
  return undefined;
}
