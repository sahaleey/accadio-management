import { existsSync } from "node:fs";
import { productionConfig } from "../apps/api/src/production-config.ts";
for (const name of [".env.local", ".env"])
  if (existsSync(name)) process.loadEnvFile(name);
const errors = productionConfig({ ...process.env, VERCEL: "1" });
if (
  !process.env.API_INTERNAL_URL ||
  !/^https:\/\/[^/?#]+$/.test(process.env.API_INTERNAL_URL)
)
  errors.push("Set API_INTERNAL_URL to the HTTPS backend deployment origin.");
if (!process.env.DATABASE_DIRECT_URL && !process.env.DATABASE_URL_UNPOOLED)
  errors.push(
    "Set DATABASE_DIRECT_URL for operator-run migrations (not the pooled runtime URL).",
  );
if (!process.env.SMS_WEBHOOK_URL || !process.env.SMS_WEBHOOK_TOKEN)
  errors.push(
    "Live delivery launch is blocked until a real SMS bridge/provider is connected and tested.",
  );
if (errors.length) {
  console.error(
    "Deployment prerequisites still pending:\n" +
      errors.map((e) => "- " + e).join("\n"),
  );
  process.exitCode = 1;
} else
  console.log(
    "Environment shape checks passed. Live Neon, private Blob, SMS, cron and browser smoke tests are still required.",
  );
