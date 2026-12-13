import { createNodeHandler } from "./node-handler.js";
import { database } from "@accadio/database";
import { createApp } from "./app.js";
import { config, assets } from "./config.js";
import { maintenance } from "./maintenance.js";
import { equal } from "./security.js";

async function initialize() {
  if (!config.production || !config.url)
    throw new Error("Serverless requires production PostgreSQL configuration.");
  const db = await database({ url: config.url });
  try {
    const app = await createApp(db, {
      origin: config.origin,
      secure: true,
      logger: true,
      assets,
      codeSecret: config.codeSecret,
      smsSender: config.smsSender,
      backgroundCleanup: false,
      trustedPlatformProxy: process.env.VERCEL === "1",
    });
    app.get("/api/v1/internal/maintenance", async (req, reply) => {
      const supplied = req.headers.authorization;
      if (
        !config.cronSecret ||
        typeof supplied !== "string" ||
        !equal(supplied, "Bearer " + config.cronSecret)
      )
        return reply.code(401).send({ code: "UNAUTHORIZED" });
      await maintenance(db, assets);
      return { ok: true };
    });
    await app.ready();
    return app;
  } catch (error) {
    await db.close();
    throw error;
  }
}
export default createNodeHandler(initialize);
