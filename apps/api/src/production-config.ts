/** Pure validation: safe to use in preflight without opening a database. */
export function productionConfig(env: NodeJS.ProcessEnv) {
  const errors: string[] = [];
  const httpsOrigin = (value?: string) => {
    try {
      const u = new URL(value || "");
      return (
        u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        u.origin === value
      );
    } catch {
      return false;
    }
  };
  if (!httpsOrigin(env.APP_ORIGIN))
    errors.push(
      "APP_ORIGIN must be an exact HTTPS frontend origin (no trailing slash).",
    );
  try {
    const u = new URL(env.DATABASE_URL || "");
    if (
      !["postgres:", "postgresql:"].includes(u.protocol) ||
      !u.hostname ||
      !u.pathname.slice(1) ||
      !["require", "verify-full"].includes(u.searchParams.get("sslmode") || "")
    )
      throw new Error();
  } catch {
    errors.push(
      "DATABASE_URL must be a PostgreSQL URL with sslmode=require or verify-full.",
    );
  }
  if (!/^[a-f0-9]{64,}$/i.test(env.DELIVERY_CODE_SECRET || ""))
    errors.push(
      "DELIVERY_CODE_SECRET must contain at least 32 random bytes encoded as hex.",
    );
  const neonStorage = !!env.AWS_ENDPOINT_URL_S3;
  if (neonStorage) {
    try {
      const endpoint = new URL(env.AWS_ENDPOINT_URL_S3!);
      if (
        endpoint.protocol !== "https:" ||
        endpoint.username ||
        endpoint.password
      )
        throw new Error();
    } catch {
      errors.push(
        "AWS_ENDPOINT_URL_S3 must be a private storage HTTPS endpoint.",
      );
    }
    if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY || !env.AWS_REGION)
      errors.push(
        "Neon object storage requires AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_REGION.",
      );
  }
  if (env.VERCEL && !env.BLOB_READ_WRITE_TOKEN && !neonStorage)
    errors.push(
      "Vercel requires private Neon object storage or a private Blob store.",
    );
  if (!neonStorage && !env.BLOB_READ_WRITE_TOKEN && !env.PRIVATE_ASSET_DIR)
    errors.push("Configure durable private photo storage.");
  if (env.SMS_WEBHOOK_URL) {
    try {
      if (new URL(env.SMS_WEBHOOK_URL).protocol !== "https:") throw new Error();
    } catch {
      errors.push("SMS_WEBHOOK_URL must use HTTPS.");
    }
    if (!env.SMS_WEBHOOK_TOKEN || env.SMS_WEBHOOK_TOKEN.length < 32)
      errors.push("SMS_WEBHOOK_TOKEN must be at least 32 characters.");
  }
  if (env.VERCEL && (!env.CRON_SECRET || env.CRON_SECRET.length < 32))
    errors.push("CRON_SECRET must be at least 32 characters on Vercel.");
  return errors;
}
