import { database } from "@accadio/database";
import { config, assets } from "./config.js";
import { createApp } from "./app.js";
import { localControl } from "./local-control.js";
const db = await database({ url: config.url, path: config.path });
let closeLocal: (() => Promise<void>) | undefined;
async function closeStorage() {
  const close = closeLocal;
  closeLocal = undefined;
  try {
    await close?.();
  } finally {
    await db.close();
  }
}
try {
  const app = await createApp(db, {
    origin: config.origin,
    secure: config.production,
    logger: true,
    assetsRoot: config.assetsRoot,
    assets,
    codeSecret: config.codeSecret,
    smsSender: config.smsSender,
  });
  if (!config.url && !config.production)
    closeLocal = await localControl(db, config.path);
  app.addHook("onClose", closeStorage);
  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    await app.close();
    process.exit(0);
  }
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      void shutdown();
    });
  process.on("message", (message) => {
    if (message === "shutdown") void shutdown();
  });
  const address = await app.listen({ port: config.port, host: config.host });
  process.send?.({ type: "ready", address });
} catch (error) {
  await closeStorage();
  throw error;
}
