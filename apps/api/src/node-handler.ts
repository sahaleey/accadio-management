import type { IncomingMessage, ServerResponse } from "node:http";
import type { FastifyInstance } from "fastify";

/** Reuse the application/pool while awaiting response completion on every invocation. */
export function createNodeHandler(initialize: () => Promise<FastifyInstance>) {
  let instance: ReturnType<typeof initialize> | undefined;
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const app = await (instance ??= initialize().catch((error) => {
        instance = undefined;
        throw error;
      }));
      await new Promise<void>((resolve, reject) => {
        res.once("finish", resolve);
        res.once("close", resolve);
        res.once("error", reject);
        app.server.emit("request", req, res);
      });
    } catch {
      console.error(
        "API invocation failed; check backend configuration and database availability.",
      );
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.writeHead(503, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(
        JSON.stringify({
          code: "SERVICE_UNAVAILABLE",
          message: "Please try again shortly.",
        }),
      );
    }
  };
}
