import type { ChatService } from "yuke:chat";
import type { Sessions } from "yuke:plugins";
import type { SessionSettings } from "yuke:protocol";

import { assert, assertEquals, createFrame, createHost, folder, reply, test, waitForSettled } from "yuke:test";

test("the speed follows the shown session when the chat enters and leaves a child", async () => {
  using frame = createFrame({ width: 80, height: 24 });
  let chat: ChatService | undefined;
  let sessions: Sessions | undefined;
  await using host = await createHost({
    frame,
    plugins: [
      { bundled: "chat" },
      { folder: `${import.meta.dirname}/..` },
      {
        name: "probe",
        uses: ["chat"],
        apply(ctx) {
          chat = ctx.get("chat");
          sessions = ctx.get("sessions");
        },
      },
    ],
    replies: [reply.stall("A response that keeps streaming")],
  });
  assert(chat !== undefined && sessions !== undefined);
  const settings: SessionSettings = { model: { provider: "test", model: "messages" }, folder: folder(), settings: { reasoning: {}, toolChoice: "auto" } };
  const root = await host.openSession(settings);
  frame.start();
  await chat.show(root.id);
  const child = await sessions.create(settings, { parent: root.id });

  const sending = root.sendMessage("Start a response.");
  await waitForSettled();
  frame.advance(1100);
  const speed = () => frame.surface("speed").tui.status.list().find((item) => item.id === "speed:speed")?.text;
  assert(speed()?.endsWith("tok/s"));

  await chat.show(child);
  assertEquals(speed(), undefined);
  await chat.show(root.id);
  assert(speed()?.endsWith("tok/s"));

  using handle = await sessions.open(root.id, { tail: 0, onEvent() {} });
  handle.cancelTurn();
  await sending;
});
