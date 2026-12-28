// The models of subagents: the saved list, the `model` argument, the choice of a model, and the dialog of the list.

import { readTextFile, writeTextFile } from "yuke:fs";
import type { Catalog, PluginSession, ServerApply, Sessions } from "yuke:plugins";
import type { SessionSettings } from "yuke:protocol";
import {
  assert,
  assertEquals,
  assertRejects,
  createFrame,
  createHost,
  folder,
  reply,
  test,
  waitForSettled,
} from "yuke:test";
import { openModelDialog } from "../src/model-dialog.ts";
import { ModelList, type SavedModels } from "../src/models.ts";
import { apply, session } from "../src/server.ts";
import { withServices } from "./support.ts";

const OPUS = { thinking: { kind: "adaptive" }, effort: "high" };
const CATALOG = {
  list: async () => ({
    providers: [
      {
        id: "anthropic",
        models: [
          {
            id: "claude-opus",
            reasoning: [
              { level: "high", settings: OPUS },
              { level: "low", settings: {} },
            ],
          },
          { id: "claude-sonnet", reasoning: [{ level: "default", settings: {} }] },
        ],
      },
    ],
  }),
} as unknown as Catalog;
const OPUS_ENTRY = { model: "anthropic/claude-opus", reasoning: "high" };
const GONE_ENTRY = { model: "gone/model", reasoning: "high" };
const SPAWN = { description: "Read the store", message: "Read.", background: false };

/** A host with the plugin, the saved file `file`, and a record of each new session and tool. */
async function opened(file?: string, answers = 0) {
  const dataDir = folder();
  if (file !== undefined) await writeTextFile("settings.json", file, { folder: dataDir });
  const created: SessionSettings[] = [];
  const tools = new Map<string, { readonly inputSchema: { readonly properties: Record<string, unknown> } }>();
  const notices: string[] = [];
  let parentSettings: SessionSettings | undefined;
  const pluginApply: ServerApply = (ctx) => {
    const real = ctx.get("sessions");
    const sessions: Sessions = {
      ...real,
      create: (settings, options) => {
        created.push(settings);
        return real.create(parentSettings as SessionSettings, options);
      },
    };
    return apply({ ...withServices(ctx, { sessions, catalog: CATALOG }), dataDir });
  };
  const pluginSession: PluginSession = (s) => {
    parentSettings ??= s.settings;
    return session(
      Object.create(s, {
        notify: { value: (_level: string, text: string) => notices.push(text) },
        tools: {
          value: {
            add: (tool: never) => {
              tools.set((tool as { name: string }).name, tool);
              return s.tools.add(tool);
            },
          },
        },
      }),
    );
  };
  const host = await createHost({
    plugins: [{ name: "subagents", server: { apply: pluginApply, session: pluginSession } }],
    replies: Array.from({ length: answers }, () => reply.text("Done.")),
  });
  const parent = await host.openSession();
  return { host, parent, created, tools, notices, dataDir, session: () => parentSettings as SessionSettings };
}

const file = (saved: SavedModels) => JSON.stringify(saved);
const argument = (state: Awaited<ReturnType<typeof opened>>) =>
  state.tools.get("spawn_subagent")?.inputSchema.properties.model as { readonly type: string } | undefined;

const MODELS_NOTE = (ids: string) =>
  `<system_notification plugin="subagents">The subagent models are now: ${ids}. Use one as the model argument of spawn_subagent, or omit it to use the default of the user.</system_notification>`;

test("an empty list tells the model nothing, and a subagent uses the session model", async () => {
  const state = await opened(undefined, 2);
  await using _host = state.host;

  await state.parent.sendMessage("Hi.");
  await waitForSettled();
  await state.parent.call("spawn_subagent", SPAWN);

  assertEquals(argument(state)?.type, "string");
  assertEquals(state.host.requests[0]?.messages.at(-1)?.text, "Hi.");
  assertEquals(state.created, [state.session()]);
});

test("the next input tells the ready models once, and again after each change of the list", async () => {
  const state = await opened(file({ models: [OPUS_ENTRY, GONE_ENTRY] }), 5);
  await using _host = state.host;
  const texts = () => state.host.requests.map((request) => request.messages.at(-1)?.text);
  const send = async (text: string) => {
    await state.parent.sendMessage(text);
    await waitForSettled();
  };

  await send("One.");
  await send("Two.");
  const sonnet = { model: "anthropic/claude-sonnet", reasoning: "default" };
  await writeTextFile("settings.json", file({ models: [OPUS_ENTRY, sonnet] }), { folder: state.dataDir });
  await send("Three.");
  await writeTextFile("settings.json", file({ models: [] }), { folder: state.dataDir });
  await send("Four.");
  await send("Five.");

  assertEquals(texts(), [
    `${MODELS_NOTE("anthropic/claude-opus:high")}\nOne.`,
    "Two.",
    `${MODELS_NOTE("anthropic/claude-opus:high, anthropic/claude-sonnet:default")}\nThree.`,
    `<system_notification plugin="subagents">The list of subagent models is now empty. Omit the model argument of spawn_subagent.</system_notification>\nFour.`,
    "Five.",
  ]);
});

test("a chosen model sets the model and the reasoning, and it keeps the other settings", async () => {
  const state = await opened(file({ models: [OPUS_ENTRY] }), 1);
  await using _host = state.host;

  await state.parent.call("spawn_subagent", { ...SPAWN, model: "anthropic/claude-opus:high" });

  const parent = state.session();
  assertEquals(state.created, [
    {
      model: { provider: "anthropic", model: "claude-opus" },
      settings: { ...parent.settings, reasoning: OPUS },
      folder: parent.folder,
    },
  ]);
});

test("the default of the user applies with no model argument, and the argument wins over it", async () => {
  const state = await opened(
    file({
      default: "anthropic/claude-sonnet:default",
      models: [OPUS_ENTRY, { model: "anthropic/claude-sonnet", reasoning: "default" }],
    }),
    2,
  );
  await using _host = state.host;

  await state.parent.call("spawn_subagent", SPAWN);
  await state.parent.call("spawn_subagent", { ...SPAWN, model: "anthropic/claude-opus:high" });

  assertEquals(
    state.created.map((settings) => settings.model.model),
    ["claude-sonnet", "claude-opus"],
  );
});

test("a default that is gone is an error at the spawn, and no subagent starts", async () => {
  const state = await opened(file({ default: "gone/model:high", models: [GONE_ENTRY] }));
  await using _host = state.host;

  const result = await state.parent.call("spawn_subagent", SPAWN);

  assertEquals(result.isError, true);
  assertEquals(
    result.text,
    "The subagent model gone/model:high is not available. Ask the user to change the list with subagents:models.",
  );
  assertEquals(state.created, []);
});

test("a file that is not JSON names the file in the notice", async () => {
  const state = await opened("{");
  await using _host = state.host;

  await waitForSettled();

  assertEquals(
    state.notices.some((text) => text.includes("settings.json is not JSON")),
    true,
  );
});

test("a broken file gives a notice, and a spawn names the file", async () => {
  const state = await opened(`{ "models": 3 }`);
  await using _host = state.host;

  const result = await state.parent.call("spawn_subagent", SPAWN);
  await waitForSettled();

  assertEquals(
    state.notices.some((text) => text.includes("settings.json needs")),
    true,
  );
  assertEquals([result.isError, result.text.includes("settings.json needs")], [true, true]);
});

/** A frame with the dialog on a saved file in a new folder. */
async function dialog(saved?: SavedModels) {
  const frame = createFrame({ width: 70, height: 16 });
  const dataDir = folder();
  if (saved !== undefined) await writeTextFile("settings.json", file(saved), { folder: dataDir });
  const failures: string[] = [];
  await openModelDialog(frame.surface("subagents").tui, new ModelList(dataDir, CATALOG), (text) => failures.push(text));
  frame.draw();
  const stored = async (): Promise<SavedModels> => JSON.parse(await readTextFile("settings.json", { folder: dataDir }));
  return { frame, stored, failures };
}

test("the dialog shows the session model as the default, and a saved model that is not ready", async () => {
  const state = await dialog({ models: [OPUS_ENTRY, GONE_ENTRY] });
  using _frame = state.frame;
  const shown = state.frame
    .rows()
    .map((row) => row.replace(/\s{2,}/g, "  "))
    .filter((row) => row !== "");

  assertEquals(shown.slice(-5), [
    " Subagent models",
    " > Session model  default",
    "  anthropic/claude-opus:high",
    "  gone/model:high  not ready",
    " a: add · enter: set default · R: reload · esc: close",
  ]);
});

test("an add picks a model and a level, and the list saves it", async () => {
  const state = await dialog();
  using _frame = state.frame;

  state.frame.key("a");
  await waitForSettled();
  state.frame.key("enter");
  await waitForSettled();
  state.frame.key("enter");
  await waitForSettled();

  assertEquals((await state.stored()).models, [OPUS_ENTRY]);
  assert(state.frame.rows().join("\n").includes("The agent reads the new list with the next message."));
});

test("enter sets the default, the session row clears it, and d removes a model and its default", async () => {
  const state = await dialog({ models: [OPUS_ENTRY] });
  using _frame = state.frame;

  state.frame.key("down");
  state.frame.key("enter");
  await waitForSettled();
  const set = (await state.stored()).default;
  state.frame.key("up");
  state.frame.key("enter");
  await waitForSettled();
  const cleared = (await state.stored()).default;
  state.frame.key("down");
  state.frame.key("enter");
  await waitForSettled();
  state.frame.key("d");
  await waitForSettled();
  const after = await state.stored();

  assertEquals([set, cleared], ["anthropic/claude-opus:high", undefined]);
  assertEquals(after, { models: [] });
});

test("an add of a model that the list holds keeps one row", async () => {
  const state = await dialog({ models: [OPUS_ENTRY] });
  using _frame = state.frame;

  state.frame.key("a");
  await waitForSettled();
  state.frame.key("enter");
  await waitForSettled();
  state.frame.key("enter");
  await waitForSettled();

  assertEquals((await state.stored()).models, [OPUS_ENTRY]);
});

test("two quick keys build on each other, and the file holds both", async () => {
  const second = { model: "anthropic/claude-sonnet", reasoning: "default" };
  const state = await dialog({ models: [OPUS_ENTRY, second] });
  using _frame = state.frame;

  state.frame.key("down");
  state.frame.key("enter");
  state.frame.key("down");
  state.frame.key("d");
  await waitForSettled();

  assertEquals(await state.stored(), { default: "anthropic/claude-opus:high", models: [OPUS_ENTRY] });
});

test("d does nothing on the session row", async () => {
  const state = await dialog({ models: [OPUS_ENTRY] });
  using _frame = state.frame;

  state.frame.key("d");
  await waitForSettled();

  assertEquals((await state.stored()).models, [OPUS_ENTRY]);
});

test("the models command of the plugin saves a picked model through its server part", async () => {
  using frame = createFrame({ width: 70, height: 16 });
  const dataDir = folder();
  await using _host = await createHost({
    frame,
    plugins: [{ bundled: "chat" }, { folder: `${import.meta.dirname}/..`, dataDir }],
  });
  frame.start();

  assertEquals(frame.surface("test").tui.commands.run("subagents:models"), true);
  await waitForSettled();
  frame.key("a");
  await waitForSettled();
  frame.paste("test/chat");
  frame.key("enter");
  await waitForSettled();
  frame.key("enter");
  await waitForSettled();

  assertEquals(JSON.parse(await readTextFile("settings.json", { folder: dataDir })), {
    models: [{ model: "test/chat", reasoning: "default" }],
  });
});

test("a write of a value that is no model list fails and keeps the file", async () => {
  const dataDir = folder();
  const list = new ModelList(dataDir, CATALOG);
  await list.write({ models: [OPUS_ENTRY] });

  const error = await assertRejects(() => list.write({ models: "bad" }));

  assert(String(error).includes("settings.json needs"), String(error));
  assertEquals(await list.read(), { models: [OPUS_ENTRY] });
});
