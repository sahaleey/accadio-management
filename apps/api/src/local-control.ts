import { createServer, createConnection } from "node:net";
import { readFile, writeFile, unlink, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { Database } from "@accadio/database";
import { digest, secret, equal, usernameSchema } from "./security.js";
import { recoverAdmin } from "./service.js";

interface ControlInfo {
  pid: number;
  endpoint: string;
  key: string;
}
interface Recovery {
  purpose: "setup" | "reset";
  token: string;
}
const infoPath = (path: string) => path + ".admin.json";
// OS-local IPC only, with a capability readable by the same trusted operators
// who already have filesystem/database access. There is no HTTP recovery route.
export async function localControl(db: Database, path: string) {
  const key = secret();
  const suffix =
    digest(resolve(path)).slice(0, 24) + "-" + secret().slice(0, 12);
  const endpoint =
    process.platform === "win32"
      ? `\\\\.\\pipe\\accadio-${suffix}`
      : resolve(tmpdir(), `accadio-${suffix}.sock`);
  const server = createServer((socket) => {
    socket.setTimeout(10000, () => socket.destroy());
    socket.on("error", () => {});
    let input = "";
    let handled = false;
    socket.on("data", (chunk) => {
      if (handled) return;
      input += chunk.toString();
      if (Buffer.byteLength(input) > 2048) {
        handled = true;
        socket.destroy();
        return;
      }
      if (!input.includes("\n")) return;
      handled = true;
      void (async () => {
        try {
          const request = JSON.parse(input.slice(0, input.indexOf("\n")));
          if (
            request.command !== "recover-admin" ||
            typeof request.key !== "string" ||
            !equal(request.key, key)
          )
            throw new Error("The local recovery request was not authorized.");
          const username = usernameSchema.parse(request.username);
          const result = await recoverAdmin(db, username);
          socket.end(JSON.stringify({ ok: true, ...result }) + "\n");
        } catch (error) {
          socket.end(
            JSON.stringify({
              ok: false,
              message:
                error instanceof Error
                  ? error.message
                  : "Local recovery failed.",
            }) + "\n",
          );
        }
      })();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  try {
    await mkdir(dirname(infoPath(path)), { recursive: true });
    await writeFile(
      infoPath(path),
      JSON.stringify({ pid: process.pid, endpoint, key }),
      { mode: 0o600 },
    );
  } catch (error) {
    await new Promise<void>((done) => server.close(() => done()));
    throw error;
  }
  return async () => {
    await new Promise<void>((done) => server.close(() => done()));
    try {
      const info = JSON.parse(await readFile(infoPath(path), "utf8"));
      if (info.key === key) await unlink(infoPath(path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  };
}
export async function recoverUsingLocalApi(
  path: string,
  username: string,
): Promise<Recovery | null> {
  let info: ControlInfo;
  try {
    info = JSON.parse(await readFile(infoPath(path), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(
      "The local API recovery connection file is invalid. Restart the local preview.",
    );
  }
  if (
    !Number.isSafeInteger(info.pid) ||
    info.pid < 1 ||
    typeof info.endpoint !== "string" ||
    !/^[a-f0-9]{64}$/.test(info.key)
  )
    throw new Error("The local API recovery connection file is invalid.");
  try {
    process.kill(info.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return null;
    throw error;
  }
  return new Promise<Recovery>((resolve, reject) => {
    const socket = createConnection(info.endpoint);
    let input = "";
    socket.setTimeout(10000, () => {
      socket.destroy();
      reject(
        new Error(
          "The local API did not respond to recovery. Restart the preview and try again.",
        ),
      );
    });
    socket.on("error", () =>
      reject(
        new Error(
          "Could not contact the running local API. Restart the preview to enable Admin recovery.",
        ),
      ),
    );
    socket.on("connect", () =>
      socket.write(
        JSON.stringify({ command: "recover-admin", username, key: info.key }) +
          "\n",
      ),
    );
    socket.on("data", (chunk) => {
      input += chunk.toString();
      if (input.length > 4096) {
        socket.destroy();
        reject(new Error("Invalid local API recovery response."));
      }
    });
    socket.on("end", () => {
      try {
        const result = JSON.parse(input);
        if (!result.ok)
          throw new Error(result.message || "Local recovery failed.");
        if (
          !["setup", "reset"].includes(result.purpose) ||
          !/^[a-f0-9]{64}$/.test(result.token)
        )
          throw new Error("Invalid local API recovery response.");
        resolve({ purpose: result.purpose, token: result.token });
      } catch (error) {
        reject(error);
      }
    });
  });
}
