import type { ServerContext } from "yuke:plugins";
import type { SessionId } from "yuke:protocol";

import type { SavedModels } from "./models.ts";
import { Titles } from "./titles.ts";

export function apply(ctx: ServerContext): () => Promise<void> {
  const titles = new Titles(ctx);

  ctx.setRequestHandler("models.read", () => titles.models.read());
  ctx.setRequestHandler("models.write", (saved) => titles.models.write(saved as SavedModels));
  ctx.setRequestHandler("regenerate", (id) => titles.regenerate(id as SessionId));

  return () => titles.close();
}
