import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { productionConfig } from "./production-config.js";
import { privateBlobAssets, localAssets } from "./asset-store.js";
import { webhookSms } from "./sms.js";
import { neonAssets } from "./neon-assets.js";
export const root = resolve(import.meta.dirname, "../../..");
if (!process.env.VERCEL)
  for (const file of [".env.local", ".env"])
    if (existsSync(resolve(root, file)))
      process.loadEnvFile(resolve(root, file));
export const config = {
  origin: process.env.APP_ORIGIN || "http://localhost:3000",
  production: process.env.NODE_ENV === "production",
  url: process.env.DATABASE_URL,
  directUrl:
    process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL_UNPOOLED,
  path: resolve(root, process.env.LOCAL_DATABASE_PATH || ".local/database"),
  host: process.env.API_HOST || "127.0.0.1",
  port: Number(process.env.API_PORT || 4000),
  assetsRoot: process.env.PRIVATE_ASSET_DIR
    ? resolve(root, process.env.PRIVATE_ASSET_DIR)
    : process.env.NODE_ENV === "production"
      ? undefined
      : resolve(root, ".local/private-assets"),
  codeSecret: process.env.DELIVERY_CODE_SECRET,
  smsSender:
    process.env.SMS_WEBHOOK_URL && process.env.SMS_WEBHOOK_TOKEN
      ? webhookSms(process.env.SMS_WEBHOOK_URL, process.env.SMS_WEBHOOK_TOKEN)
      : undefined,
  cronSecret: process.env.CRON_SECRET,
};
if (config.production) {
  const errors = productionConfig(process.env);
  if (errors.length) throw new Error(errors.join("\n"));
}
export const assets = process.env.AWS_ENDPOINT_URL_S3
  ? neonAssets(process.env.NEON_STORAGE_BUCKET || "uploads")
  : process.env.BLOB_READ_WRITE_TOKEN
    ? privateBlobAssets(process.env.BLOB_READ_WRITE_TOKEN)
    : config.assetsRoot
      ? localAssets(config.assetsRoot)
      : undefined;
