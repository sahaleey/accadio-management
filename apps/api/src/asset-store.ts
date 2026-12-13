import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { put, get, del } from "@vercel/blob";

export interface AssetStore {
  write(key: string, bytes: Buffer): Promise<void>;
  read(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}
function checked(key: string) {
  if (!/^(?:proof-)?[a-f0-9-]+\.webp$/.test(key))
    throw new Error("Invalid private asset key.");
  return key;
}
export function localAssets(root: string): AssetStore {
  return {
    async write(key, bytes) {
      await mkdir(root, { recursive: true });
      await writeFile(resolve(root, checked(key)), bytes, {
        flag: "wx",
        mode: 0o600,
      });
    },
    read: (key) => readFile(resolve(root, checked(key))),
    async remove(key) {
      await unlink(resolve(root, checked(key))).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    },
  };
}
export function privateBlobAssets(
  token: string,
  sdk = { put, get, del },
): AssetStore {
  const path = (key: string) => "accadio/" + checked(key);
  return {
    async write(key, bytes) {
      await sdk.put(path(key), bytes, {
        token,
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: false,
        contentType: "image/webp",
      });
    },
    async read(key) {
      const result = await sdk.get(path(key), {
        token,
        access: "private",
        useCache: false,
      });
      if (!result || result.statusCode !== 200)
        throw new Error("Private photo unavailable.");
      return Buffer.from(await new Response(result.stream).arrayBuffer());
    },
    async remove(key) {
      await sdk.del(path(key), { token });
    },
  };
}
export const assetStore = (value?: string | AssetStore) =>
  typeof value === "string" ? localAssets(value) : value;
