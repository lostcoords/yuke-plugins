import type { ChatService, ChatView } from "yuke:chat";
import { writeTextFile } from "yuke:fs";
import { assert, assertEquals, createFrame, createHost, type FrameTest, folder, test, waitForSettled } from "yuke:test";

async function dashboard(frame: FrameTest, savedModel = false) {
  const dataDir = folder();
  if (savedModel) {
    await writeTextFile("choice.json", JSON.stringify({
      model: { provider: "test", model: "messages" },
      reasoning: "default",
    }), { folder: dataDir });
  }
  const ran: string[] = [];
  let removeUsage: (() => void) | undefined;
  let chat: ChatService | undefined;
  let view: ChatView | undefined;
  const host = await createHost({
    frame,
    plugins: [
      { bundled: "chat", dataDir },
      { folder: `${import.meta.dirname}/..` },
      {
        name: "usage",
        uses: ["chat", "dashboard"],
        apply(ctx) {
          chat = ctx.get("chat");
          chat.addViewWatcher((current) => { view = current; });
          ctx.get("tui")?.commands.add({ name: "open", run: () => { ran.push("usage:open"); } });
          removeUsage = ctx.get("dashboard").addItem({ key: "u", label: "Usage", command: "usage:open" });
          ctx.get("dashboard").addItem({ key: "m", label: "My model", command: "usage:open" });
        },
      },
    ],
  });
  frame.start();
  await waitForSettled();
  assert(removeUsage !== undefined);
  assert(chat !== undefined);
  assert(view !== undefined);
  return { host, ran, removeUsage, chat, composer: view.composer };
}

test("an item of another plugin shows in the menu and runs in a fresh chat with a saved model", async () => {
  using frame = createFrame({ width: 100, height: 60 });
  const { host, ran, chat } = await dashboard(frame, true);
  await using _host = host;
  assert(chat.sessionId() !== undefined);
  const shown = frame.rows().join("\n");
  assert(shown.includes("unleash your harness"), shown);
  assert(/Usage\s+u/.test(shown), shown);
  assert(/Choose a model\s+m/.test(shown), shown);
  assert(!shown.includes("My model"), shown);
  frame.key("u");
  assertEquals(ran, ["usage:open"]);

  assert(frame.surface("dashboard").tui.commands.run("chat:new"));
  await waitForSettled();
  assert(chat.sessionId() !== undefined);
  frame.key("u");
  assertEquals(ran, ["usage:open", "usage:open"]);
});

test("the remover takes an item out of the menu and its key types", async () => {
  using frame = createFrame({ width: 100, height: 60 });
  const { host, ran, removeUsage, composer } = await dashboard(frame);
  await using _host = host;
  removeUsage();
  const shown = frame.rows().join("\n");
  frame.key("u");
  assert(!shown.includes("Usage"), shown);
  assertEquals([ran, composer.state.text], [[], "u"]);
});

test("a typed key turns the menu keys off until the draft resets", async () => {
  using frame = createFrame({ width: 100, height: 60 });
  const { host, composer, ran } = await dashboard(frame);
  await using _host = host;
  frame.key("i");
  frame.key("u");
  const typed = composer.state.text;
  composer.reset({ text: "", spans: [], selection: { anchor: 0, head: 0 } });
  frame.key("u");
  assertEquals([typed, ran], ["u", ["usage:open"]]);
});
