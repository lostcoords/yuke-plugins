// Rex reads two terminal protocols from the pty of yuke:
// - OSC 7501, program status: https://www.superlogical.com/rex/docs/build/program-status
// - OSC 7577, program resume: https://www.superlogical.com/rex/docs/build/program-resume
import type { Cleanup, PluginContext, SessionContext } from "yuke:plugins";
import { Command, env } from "yuke:process";
import type { BlockPosition, InteractionId, SessionId, ToolCall, TurnEnd } from "yuke:protocol";
import type { Tui } from "yuke:tui";

const writeTimeoutMs = 2000;
const messageLimit = 200;
const titlePollMs = 3000;
const titleMark = "🦗";
const statusDelayMs = 300;
const toolSubjectLimit = 60;
const subjectKeys = ["command", "path", "description", "query", "url"];
const rexNote =
  "You run in a Rex terminal. $REX_BLOCK names your pane, and rex commands act on its session. " +
  "Use the rex skill to open tabs, split panes, run commands, and read other terminals.";

// A child of yuke has no controlling terminal, so it finds the pty of yuke, its parent, and writes to it by path.
const findTerminal = `tty=$(ps -o tty= -p "$PPID" | tr -d ' ')
case $tty in ''|'?'|'??') echo "yuke has no terminal" >&2; exit 1 ;; esac
printf '/dev/%s' "$tty"`;
const writeStatus = String.raw`printf '\033]7501;%s\033\\' "$2" > "$1"`;
// printf is a builtin of sh, so the token stays out of the process list.
const writeResume = String.raw`body="pid=$PPID:time=$(date +%s):$2"
mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-64)
printf '\033]7577;%s:mac=%s\033\\' "$body" "$mac" > "$1"`;

type Status =
  | { readonly state: "idle" | "done" }
  | { readonly state: "working"; readonly message: string }
  | { readonly state: "blocked" | "error"; readonly message: string };

interface Session {
  readonly parent: SessionId | undefined;
  running: boolean;
  /** The text of each open question. */
  readonly questions: Map<InteractionId, string>;
  /** The running tool calls, by position, oldest first. */
  readonly tools: Map<string, string>;
}

/** Adds a short note about Rex to the system prompt. */
export function session(s: SessionContext): undefined {
  if (!env.get("REX_BLOCK")) return undefined;
  s.addHook("prompt.build", (event) => ({ sections: { ...event.sections, rex: rexNote } }));
  return undefined;
}

export function apply(ctx: PluginContext): Cleanup | undefined {
  const tui = ctx.get("tui");
  if (!tui || !env.get("REX_BLOCK")) return undefined;
  return start(ctx, tui);
}

function start(ctx: PluginContext, tui: Tui): Cleanup {
  const chat = ctx.get("chat");
  const sessionStore = ctx.get("sessions");
  const canResume = env.get("OSC7577_TOKEN") !== undefined;
  const sessions = new Map<SessionId, Session>();
  const terminal = run(findTerminal, [], ctx.signal);
  let ended: Status = { state: "idle" };
  let sentStatus = "";
  let sentResume = "";
  let failed = false;
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  let title: string | undefined;
  let titleRequest = 0;
  let removeTitle: (() => void) | undefined;

  // One queue keeps the reports in order, because each report replaces the one before it.
  function report(script: string, body: string, signal: AbortSignal): Promise<void> {
    queue = queue.then(async () => {
      try {
        await run(script, [await terminal, body], signal);
      } catch (error) {
        if (failed || signal.aborted) return;
        failed = true;
        ctx.notify("warn", `Rex report failed: ${String(error)}`);
      }
    });
    return queue;
  }

  // Tool calls change the status often, so one report covers the changes of a short time.
  function scheduleStatus(): void {
    if (statusTimer !== undefined) return;
    statusTimer = setTimeout(() => {
      statusTimer = undefined;
      refreshStatus();
    }, statusDelayMs);
  }

  function refreshStatus(): void {
    const body = statusBody(currentStatus());
    if (body === sentStatus) return;
    sentStatus = body;
    void report(writeStatus, body, ctx.signal);
  }

  function currentStatus(): Status {
    for (const session of sessions.values()) {
      for (const question of session.questions.values()) return { state: "blocked", message: question };
    }
    let tool = "";
    let running = false;
    let subagents = 0;
    for (const session of sessions.values()) {
      if (!session.running) continue;
      running = true;
      if (session.parent !== undefined) subagents++;
      else for (const text of session.tools.values()) tool = text;
    }
    if (!running) return ended;

    const parts = tool === "" ? [] : [tool];
    if (subagents > 0) parts.push(subagents === 1 ? "1 subagent" : `${subagents} subagents`);
    return { state: "working", message: parts.join(" · ") };
  }

  /** The root of the shown tree. A child session shows read-only, so the root is the conversation. */
  function shownRoot(): SessionId | undefined {
    let id = chat.sessionId();
    let parent = id === undefined ? undefined : sessions.get(id)?.parent;
    while (parent !== undefined) {
      id = parent;
      parent = sessions.get(id)?.parent;
    }
    return id;
  }

  function refreshResume(): void {
    if (!canResume) return;
    const id = shownRoot();
    const body = id === undefined ? "clear=1" : `argv=${["yuke", "--resume", id].map(encode).join(",")}`;
    if (body === sentResume) return;
    sentResume = body;
    void report(writeResume, body, ctx.signal);
  }

  // Rex names the tab after the window title. The session title is the summary of the conversation.
  async function refreshTitle(): Promise<void> {
    const request = ++titleRequest;
    const id = shownRoot();
    const next = id === undefined ? undefined : (await sessionStore.get(id).catch(() => undefined))?.title;
    // A later call can resolve first, and an older answer must not replace it.
    if (request !== titleRequest || next === title || ctx.signal.aborted) return;
    title = next;
    removeTitle?.();
    // An empty title hides the title of the shell, so a session without a title shows the title of the shell.
    // Rex has no yuke icon, so a mark at the start of the title shows a yuke tab.
    removeTitle = next === undefined ? undefined : tui.setTitle(() => `${titleMark} ${next}`);
    tui.requestFrame();
  }

  function refreshShown(): void {
    refreshResume();
    void refreshTitle();
  }

  ctx.addListener("session.opened", (data) => {
    sessions.set(data.sessionId, {
      parent: data.parent,
      running: data.state === "running",
      questions: new Map(data.interactions.map((id) => [id, ""])),
      tools: new Map(),
    });
    // Another conversation has no result yet.
    if (data.parent === undefined) ended = { state: "idle" };
    refreshStatus();
    refreshShown();
  });
  ctx.addListener("session.closed", (data) => {
    sessions.delete(data.sessionId);
    refreshStatus();
  });
  ctx.addListener("session.update", (data) => {
    const session = sessions.get(data.sessionId);
    if (!session) return;
    const update = data.update;
    switch (update.kind) {
      case "state":
        session.running = update.state === "running";
        if (!session.running) session.tools.clear();
        // A new turn of a root hides the result of the turn before it. A subagent keeps that result.
        if (session.running && session.parent === undefined) ended = { state: "idle" };
        break;
      case "interactionRequested":
        session.questions.set(update.interactionId, update.request.questions[0]?.question ?? "");
        break;
      case "interactionClosed":
        session.questions.delete(update.interactionId);
        break;
      case "toolStarted":
        session.tools.set(positionKey(update.position), describeTool(update.call));
        scheduleStatus();
        return;
      case "toolFinished":
        session.tools.delete(positionKey(update.position));
        scheduleStatus();
        return;
      case "commit":
        // The result of a subagent is no result for the user.
        if (update.commit.end === undefined || session.parent !== undefined) return;
        ended = endStatus(update.commit.end);
        break;
      default:
        return;
    }
    refreshStatus();
  });
  const removeChangeListener = chat.addChangeListener(refreshShown);
  // A rename gives no event, and the titles plugin renames a session after its first turn.
  const titleTimer = setInterval(() => void refreshTitle(), titlePollMs);
  refreshStatus();
  refreshShown();

  return async () => {
    removeChangeListener();
    clearInterval(titleTimer);
    clearTimeout(statusTimer);
    // The plugin signal is already aborted during cleanup. Rex drops the resume record itself when yuke exits.
    await report(writeStatus, "state=clear", AbortSignal.timeout(writeTimeoutMs));
  };
}

function endStatus(end: TurnEnd): Status {
  switch (end.kind) {
    case "completed":
    case "stopped":
      return { state: "done" };
    case "cancelled":
      return { state: "idle" };
    case "failed":
      return { state: "error", message: end.error };
  }
}

/** The key of a tool call: its event and its block. */
function positionKey(position: BlockPosition): string {
  return `${String(position.eventNumber)}:${position.blockIndex}`;
}

/** The tool name and its main argument, such as `exec: npm test`. */
function describeTool(call: ToolCall): string {
  let args: unknown;
  try {
    args = JSON.parse(call.arguments || "{}");
  } catch {
    return call.name;
  }
  if (typeof args !== "object" || args === null) return call.name;

  const record = args as Record<string, unknown>;
  const key = subjectKeys.find((name) => typeof record[name] === "string");
  const subject = key === undefined ? Object.values(record).find((value) => typeof value === "string") : record[key];
  if (typeof subject !== "string") return call.name;

  const line = subject.replace(/\s+/g, " ").trim();
  if (line === "") return call.name;
  const short = Array.from(line);
  return `${call.name}: ${short.length > toolSubjectLimit ? `${short.slice(0, toolSubjectLimit - 1).join("")}…` : line}`;
}

function statusBody(status: Status): string {
  const pairs = [`state=${status.state}`];
  if (status.state === "blocked") pairs.push("kind=question");
  pairs.push("app=yuke");
  if ("message" in status) {
    // The protocol takes one line without control characters.
    const message = Array.from(status.message.replace(/\p{Cc}+/gu, " ").trim())
      .slice(0, messageLimit)
      .join("");
    if (message !== "") pairs.push(`msg=${encode(message)}`);
  }
  return pairs.join(":");
}

/** Standard base64 of the UTF-8 bytes of `text`. */
function encode(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

async function run(script: string, args: readonly string[], signal: AbortSignal): Promise<string> {
  const output = await new Command("sh", {
    args: ["-c", script, "sh", ...args],
    cwd: "/",
    signal: AbortSignal.any([signal, AbortSignal.timeout(writeTimeoutMs)]),
  }).output();
  if (!output.success) {
    const detail = new TextDecoder().decode(output.stderr).trim();
    throw new Error(`sh exited with code ${output.code}${detail ? `: ${detail}` : ""}`);
  }
  return new TextDecoder().decode(output.stdout);
}
