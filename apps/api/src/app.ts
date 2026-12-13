import { registerInventory } from "./inventory.js";
import type { AssetStore } from "./asset-store.js";
import type { SmsSender } from "./sms.js";
import { registerDashboard } from "./dashboard.js";
import { registerCollections } from "./collections.js";
import Fastify, { type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import { z, ZodError } from "zod";
import { registerRiderSafety, positionSchema } from "./rider-safety.js";
import { registerOrders } from "./orders.js";
import type { Database, Connection } from "@accadio/database";
import { roles } from "@accadio/contracts";
import {
  digest,
  secret,
  equal,
  passwordHash,
  passwordMatches,
  passwordSchema,
  usernameSchema,
} from "./security.js";
import {
  managedStaffSql,
  requireManagedStaff,
  validateDelegation,
  delegationWorkplace,
  AppError,
  insist,
  audit,
  readSession,
  publicSession,
  newSession,
  revoke,
  issueToken,
  replaceScopes,
  lockAccess,
  staffDto,
  protectLastAdmin,
  provision,
  rateLimit,
} from "./service.js";

const scopeSchema = z
  .object({ brandId: z.uuid(), branchId: z.uuid() })
  .strict();
const displayName = z.string().trim().min(1).max(120);
export async function createApp(
  db: Database,
  options: {
    origin: string;
    secure?: boolean;
    logger?: boolean;
    assetsRoot?: string;
    assets?: AssetStore;
    codeSecret?: string;
    smsSender?: SmsSender;
    backgroundCleanup?: boolean;
    trustedPlatformProxy?: boolean;
  },
) {
  const app = Fastify({
    // Twelve fully specified Unicode cake lines can exceed 32 KiB.
    bodyLimit: 131072,
    logger: options.logger
      ? {
          redact: [
            "req.headers.cookie",
            "req.headers.authorization",
            "req.headers.x-csrf-token",
          ],
          serializers: {
            req: (req) => ({
              method: req.method,
              url: req.url?.split("?")[0],
              id: req.id,
            }),
          },
        }
      : false,
    trustProxy: options.trustedPlatformProxy
      ? (_address, hop) => hop === 0
      : false,
  });
  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
  });
  const sessionName = options.secure
    ? "__Host-accadio_session"
    : "accadio_session";
  const csrfName = options.secure ? "__Host-accadio_csrf" : "accadio_csrf";
  const cookieOptions = {
    httpOnly: true,
    secure: !!options.secure,
    sameSite: "lax" as const,
    path: "/",
  };
  const token = (req: FastifyRequest) => req.cookies[sessionName];
  const dummy = await passwordHash(secret());
  async function authenticated(req: FastifyRequest, conn: Connection = db) {
    const user = await readSession(conn, token(req));
    insist(
      user,
      401,
      "SIGN_IN_REQUIRED",
      "Your session has ended. Sign in to continue.",
    );
    return user;
  }
  async function admin(
    req: FastifyRequest,
    conn: Connection = db,
    recent = false,
  ) {
    const user = await authenticated(req, conn);
    insist(
      user.permissions.includes("access.manage"),
      403,
      "FORBIDDEN",
      "Your account cannot manage staff access.",
    );
    if (recent)
      insist(
        user.recent,
        403,
        "REAUTH_REQUIRED",
        "Confirm your password to make this change.",
      );
    return user;
  }
  async function adminWrite<T>(
    req: FastifyRequest,
    fn: (
      tx: Connection,
      user: NonNullable<Awaited<ReturnType<typeof readSession>>>,
    ) => Promise<T>,
  ) {
    return db.transaction(async (tx) => {
      await lockAccess(tx);
      const user = await admin(req, tx, true);
      return fn(tx, user);
    });
  }
  app.addHook("onRequest", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      insist(
        req.headers.origin === options.origin,
        403,
        "ORIGIN_REJECTED",
        "This request did not come from the ACCADIO workspace.",
      );
      const csrf = req.headers["x-csrf-token"];
      insist(
        typeof csrf === "string" &&
          /^[a-f0-9]{64}$/.test(csrf) &&
          !!req.cookies[csrfName] &&
          equal(csrf, req.cookies[csrfName]!),
        403,
        "CSRF_REJECTED",
        "Refresh the page and try again.",
      );
      insist(
        req.headers["content-type"]?.startsWith("application/json"),
        415,
        "JSON_REQUIRED",
        "Send a JSON request.",
      );
    }
  });
  app.setErrorHandler((error, req, reply) => {
    if (error instanceof ZodError)
      return reply.code(422).send({
        code: "INVALID_FORM",
        message: "Check the highlighted fields.",
        fieldErrors: error.issues.reduce<Record<string, string[]>>(
          (result, issue) => {
            const path =
              issue.path[0] === "draft" ? issue.path.slice(1) : issue.path;
            const key = path.join(".") || "form";
            (result[key] ||= []).push(issue.message);
            return result;
          },
          {},
        ),
        requestId: req.id,
      });
    if (error instanceof AppError)
      return reply.code(error.status).send({
        code: error.code,
        message: error.message,
        requestId: req.id,
        ...error.details,
      });
    const raw = error as { code?: string; statusCode?: number };
    if (raw.code === "23505")
      return reply.code(409).send({
        code: "DUPLICATE",
        message: "That username is already in use.",
        requestId: req.id,
      });
    if (raw.statusCode && raw.statusCode < 500)
      return reply.code(raw.statusCode).send({
        code: "INVALID_REQUEST",
        message: "The request could not be accepted.",
        requestId: req.id,
      });
    // Do not log SQL parameters, credentials, request bodies or reset links.
    req.log.error({ code: raw.code, requestId: req.id }, "Request failed");
    return reply.code(503).send({
      code: "SERVICE_UNAVAILABLE",
      message: "The workspace is temporarily unavailable. Please try again.",
      requestId: req.id,
    });
  });
  app.setNotFoundHandler((_req, reply) =>
    reply
      .code(404)
      .send({ code: "NOT_FOUND", message: "This endpoint does not exist." }),
  );
  app.get("/api/v1/health", async () => {
    await db.query("SELECT 1");
    return { status: "ok" };
  });
  app.get("/api/v1/auth/csrf", async (req, reply) => {
    const current = req.cookies[csrfName];
    const value =
      current && /^[a-f0-9]{64}$/.test(current) ? current : secret();
    reply.setCookie(csrfName, value, { ...cookieOptions, maxAge: 8 * 3600 });
    return { csrfToken: value };
  });
  app.get("/api/v1/auth/session", async (req) =>
    publicSession(await authenticated(req)),
  );
  app.post("/api/v1/auth/sign-in", async (req, reply) => {
    const data = z
      .object({
        username: z.string().trim().min(1).max(64),
        password: z.string().min(1).max(128),
        location: positionSchema.optional(),
      })
      .strict()
      .parse(req.body);
    const username = data.username.toLowerCase();
    await rateLimit(db, "login-source", req.ip, 80);
    await rateLimit(db, "login-account", username, 12);
    const found = (
      await db.query(
        "SELECT u.*,c.password_hash FROM users u JOIN credentials c ON c.user_id=u.id WHERE u.username_normalized=$1",
        [username],
      )
    ).rows[0];
    const match = await passwordMatches(
      found?.password_hash || dummy,
      data.password,
    );
    if (!found || !match || found.status !== "active") {
      await audit(db, null, null, "auth.sign_in", {}, req.id, "denied");
      throw new AppError(
        401,
        "INVALID_CREDENTIALS",
        "The username or password is incorrect.",
      );
    }
    if (found.role_id === "rider")
      insist(
        data.location,
        403,
        "GPS_REQUIRED",
        "Allow a fresh GPS location to sign in as a Rider. Location history is recorded only during your on-duty shift.",
      );
    const value = await db.transaction(async (tx) => {
      await lockAccess(tx);
      const current = (
        await tx.query(
          "SELECT u.status,u.role_id,c.password_hash FROM users u JOIN credentials c ON c.user_id=u.id WHERE u.id=$1",
          [found.id],
        )
      ).rows[0];
      insist(
        current.status === "active" &&
          current.password_hash === found.password_hash,
        401,
        "INVALID_CREDENTIALS",
        "The username or password is incorrect.",
      );
      if (token(req))
        await tx.query(
          "UPDATE sessions SET revoked_at=now() WHERE token_hash=$1",
          [digest(token(req)!)],
        );
      if (current.role_id === "rider")
        insist(
          data.location,
          403,
          "GPS_REQUIRED",
          "Allow a fresh GPS location to sign in as a Rider.",
        );
      const fresh = await newSession(tx, found.id);
      await tx.query("UPDATE users SET last_login_at=now() WHERE id=$1", [
        found.id,
      ]);
      await audit(tx, found.id, found.id, "auth.sign_in", {}, req.id);
      return {
        token: fresh,
        user: publicSession((await readSession(tx, fresh))!),
      };
    });
    reply.setCookie(sessionName, value.token, {
      ...cookieOptions,
      maxAge: 8 * 3600,
    });
    reply.setCookie(csrfName, secret(), { ...cookieOptions, maxAge: 8 * 3600 });
    return value.user;
  });
  app.post("/api/v1/auth/sign-out", async (req, reply) => {
    if (token(req))
      await db.query(
        "UPDATE rider_shifts SET ended_at=now() WHERE session_id IN(SELECT id FROM sessions WHERE token_hash=$1) AND ended_at IS NULL",
        [digest(token(req)!)],
      );
    if (token(req))
      await db.query(
        "UPDATE sessions SET revoked_at=now() WHERE token_hash=$1",
        [digest(token(req)!)],
      );
    reply
      .clearCookie(sessionName, cookieOptions)
      .clearCookie(csrfName, cookieOptions)
      .code(204)
      .send();
  });
  app.post("/api/v1/auth/activity", async (req) => {
    const user = await authenticated(req);
    await db.query(
      `UPDATE sessions SET last_activity_at=now(),idle_expires_at=LEAST(expires_at,now()+interval '60 minutes') WHERE id=$1 AND revoked_at IS NULL AND expires_at>now() AND idle_expires_at>now()`,
      [user.sessionId],
    );
    return { ok: true };
  });
  app.post("/api/v1/auth/reauthenticate", async (req) => {
    const data = z
      .object({ password: z.string().min(1).max(128) })
      .strict()
      .parse(req.body);
    const user = await authenticated(req);
    await rateLimit(db, "reauth", user.id, 12);
    const encoded = (
      await db.query("SELECT password_hash FROM credentials WHERE user_id=$1", [
        user.id,
      ])
    ).rows[0].password_hash;
    insist(
      await passwordMatches(encoded, data.password),
      401,
      "INVALID_PASSWORD",
      "The password is incorrect.",
    );
    await db.transaction(async (tx) => {
      await lockAccess(tx);
      const fresh = await authenticated(req, tx);
      const current = (
        await tx.query(
          "SELECT password_hash FROM credentials WHERE user_id=$1",
          [fresh.id],
        )
      ).rows[0];
      insist(
        current.password_hash === encoded,
        401,
        "SIGN_IN_REQUIRED",
        "Sign in again.",
      );
      await tx.query(
        "UPDATE sessions SET reauthenticated_at=now() WHERE id=$1",
        [fresh.sessionId],
      );
    });
    return { ok: true };
  });
  app.post("/api/v1/auth/sign-out-all", async (req, reply) => {
    await db.transaction(async (tx) => {
      await lockAccess(tx);
      const user = await authenticated(req, tx);
      insist(
        user.recent,
        403,
        "REAUTH_REQUIRED",
        "Confirm your password first.",
      );
      await revoke(tx, user.id);
      await audit(tx, user.id, user.id, "auth.sessions_revoked", {}, req.id);
    });
    reply
      .clearCookie(sessionName, cookieOptions)
      .clearCookie(csrfName, cookieOptions)
      .code(204)
      .send();
  });
  app.post("/api/v1/auth/password/change", async (req, reply) => {
    const data = z
      .object({
        currentPassword: z.string().min(1).max(128),
        newPassword: passwordSchema,
      })
      .strict()
      .parse(req.body);
    const user = await authenticated(req);
    await rateLimit(db, "change-password", user.id, 12);
    const before = (
      await db.query("SELECT password_hash FROM credentials WHERE user_id=$1", [
        user.id,
      ])
    ).rows[0].password_hash;
    insist(
      await passwordMatches(before, data.currentPassword),
      401,
      "INVALID_PASSWORD",
      "The current password is incorrect.",
    );
    insist(
      data.currentPassword !== data.newPassword,
      422,
      "SAME_PASSWORD",
      "Choose a different passphrase.",
    );
    const encoded = await passwordHash(data.newPassword);
    await db.transaction(async (tx) => {
      await lockAccess(tx);
      const current = await authenticated(req, tx);
      const credential = (
        await tx.query(
          "SELECT password_hash FROM credentials WHERE user_id=$1",
          [current.id],
        )
      ).rows[0];
      insist(
        credential.password_hash === before,
        409,
        "STALE_PASSWORD",
        "Your password changed. Sign in again.",
      );
      await tx.query(
        "UPDATE credentials SET password_hash=$1,password_changed_at=now() WHERE user_id=$2",
        [encoded, current.id],
      );
      await tx.query(
        "UPDATE credential_tokens SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL",
        [current.id],
      );
      await revoke(tx, current.id);
      await audit(
        tx,
        current.id,
        current.id,
        "auth.password_changed",
        {},
        req.id,
      );
    });
    reply
      .clearCookie(sessionName, cookieOptions)
      .clearCookie(csrfName, cookieOptions);
    return { ok: true };
  });
  for (const purpose of ["setup", "reset"] as const)
    app.post("/api/v1/auth/password/" + purpose, async (req) => {
      const data = z
        .object({
          token: z.string().regex(/^[a-f0-9]{64}$/),
          password: passwordSchema,
        })
        .strict()
        .parse(req.body);
      await rateLimit(db, "credential-source", req.ip, 40);
      const encoded = await passwordHash(data.password);
      await db.transaction(async (tx) => {
        await lockAccess(tx);
        const row = (
          await tx.query(
            `SELECT t.id,t.user_id,u.status FROM credential_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 AND t.purpose=$2 AND t.expires_at>now() AND t.consumed_at IS NULL FOR UPDATE OF t,u`,
            [digest(data.token), purpose],
          )
        ).rows[0];
        insist(
          row &&
            (purpose === "setup"
              ? row.status === "pending_setup"
              : row.status === "active"),
          410,
          "LINK_EXPIRED",
          "This link has expired or is no longer valid. Ask an Admin for a new link.",
        );
        await tx.query(
          "UPDATE credentials SET password_hash=$1,password_changed_at=now() WHERE user_id=$2",
          [encoded, row.user_id],
        );
        if (purpose === "setup")
          await tx.query(
            `UPDATE users SET status='active',updated_at=now() WHERE id=$1`,
            [row.user_id],
          );
        await tx.query(
          "UPDATE credential_tokens SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL",
          [row.user_id],
        );
        await revoke(tx, row.user_id);
        await audit(
          tx,
          row.user_id,
          row.user_id,
          "auth.password_" + purpose,
          {},
          req.id,
        );
      });
      return { ok: true };
    });
  app.get("/api/v1/workspaces/:role", async (req) => {
    const role = z.enum(roles).parse((req.params as { role: string }).role);
    const user = await authenticated(req);
    insist(
      user.role === role,
      403,
      "FORBIDDEN",
      "This workspace belongs to a different staff role.",
    );
    insist(
      user.scopes.length || role === "owner",
      403,
      "ACCESS_PENDING",
      "An Admin needs to assign your brand and branch access.",
    );
    return { user: publicSession(user) };
  });
  app.get("/api/v1/admin/access-catalog", async (req) => {
    const user = await admin(req);
    return {
      roles: (
        await db.query(
          "SELECT id,name FROM roles WHERE $1='owner' OR id NOT IN ('owner','admin') ORDER BY id",
          [user.role],
        )
      ).rows,
      workplaces: (
        await db.query(
          "SELECT id,name,kind FROM branches WHERE active AND ($1='owner' OR id=$2) ORDER BY kind,name",
          [user.role, user.workplaceId],
        )
      ).rows,
      scopes: user.scopes,
    };
  });
  app.get("/api/v1/admin/users", async (req) => {
    const user = await admin(req);
    const data = z
      .object({
        page: z.coerce.number().int().min(1).max(10000).default(1),
        q: z.string().max(100).default(""),
      })
      .parse(req.query);
    const where = `WHERE position(lower($1) in lower(username || ' ' || display_name))>0 AND ${managedStaffSql(2)}`;
    const total = Number(
      (await db.query(`SELECT count(*) FROM users ${where}`, [data.q, user.id]))
        .rows[0].count,
    );
    const rows = await db.query(
      `SELECT * FROM users ${where} ORDER BY created_at,id LIMIT 20 OFFSET $3`,
      [data.q, user.id, (data.page - 1) * 20],
    );
    return {
      users: await Promise.all(rows.rows.map((row) => staffDto(db, row))),
      total,
      page: data.page,
      pageSize: 20,
    };
  });
  app.post("/api/v1/admin/users", async (req, reply) => {
    const data = z
      .object({
        username: usernameSchema,
        displayName,
        role: z.enum(roles),
        workplaceId: z.uuid().optional(),
        scopes: z.array(scopeSchema).max(100).default([]),
      })
      .strict()
      .parse(req.body);
    const result = await adminWrite(req, async (tx, user) => {
      validateDelegation(user, data.role, data.scopes);
      return provision(
        tx,
        {
          ...data,
          workplaceId: await delegationWorkplace(
            tx,
            user,
            data.role,
            data.workplaceId,
          ),
        },
        user.id,
      );
    });
    reply.code(201);
    return {
      id: result.id,
      setupUrl: options.origin + "/setup#token=" + result.token,
      expiresInMinutes: 30,
    };
  });
  app.patch("/api/v1/admin/users/:id", async (req) => {
    const id = z.uuid().parse((req.params as { id: string }).id);
    const data = z
      .object({
        displayName: displayName.optional(),
        status: z
          .enum(["active", "pending_setup", "suspended", "archived"])
          .optional(),
      })
      .strict()
      .refine((value) => Object.keys(value).length > 0)
      .parse(req.body);
    await adminWrite(req, async (tx, user) => {
      await requireManagedStaff(tx, user, id);
      const before = await protectLastAdmin(tx, id, undefined, data.status);
      if (data.status === "active" || data.status === "pending_setup") {
        const credential = (
          await tx.query(
            "SELECT password_hash FROM credentials WHERE user_id=$1",
            [id],
          )
        ).rows[0];
        insist(
          data.status === "active"
            ? !!credential.password_hash
            : !credential.password_hash,
          409,
          "ACCOUNT_STATE",
          "The requested status does not match password setup.",
        );
      }
      await tx.query(
        "UPDATE users SET display_name=COALESCE($1,display_name),status=COALESCE($2,status),updated_at=now() WHERE id=$3",
        [data.displayName || null, data.status || null, id],
      );
      if (data.status && data.status !== before.status) {
        await revoke(tx, id);
        await tx.query(
          "UPDATE credential_tokens SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL",
          [id],
        );
      }
      await audit(
        tx,
        user.id,
        id,
        "staff.updated",
        {
          before: { displayName: before.display_name, status: before.status },
          after: data,
        },
        req.id,
      );
    });
    return { ok: true };
  });
  app.put("/api/v1/admin/users/:id/access", async (req) => {
    const id = z.uuid().parse((req.params as { id: string }).id);
    const data = z
      .object({
        role: z.enum(roles),
        workplaceId: z.uuid().optional(),
        scopes: z.array(scopeSchema).max(100).default([]),
      })
      .strict()
      .parse(req.body);
    await adminWrite(req, async (tx, user) => {
      await requireManagedStaff(tx, user, id);
      const before = await protectLastAdmin(tx, id, data.role);
      validateDelegation(user, data.role, data.scopes);
      const workplaceId = await delegationWorkplace(
        tx,
        user,
        data.role,
        data.workplaceId,
      );
      const scopes = await staffDto(tx, before);
      await tx.query(
        "UPDATE users SET role_id=$1,admin_brand_id=NULL,workplace_id=$3,updated_at=now() WHERE id=$2",
        [data.role, id, workplaceId],
      );
      await replaceScopes(tx, id, data.scopes, user.id);
      await revoke(tx, id);
      await audit(
        tx,
        user.id,
        id,
        "staff.access_changed",
        {
          before: { role: before.role_id, scopes: scopes.scopes },
          after: data,
        },
        req.id,
      );
    });
    return { ok: true };
  });
  app.post("/api/v1/admin/users/:id/reset", async (req) => {
    const id = z.uuid().parse((req.params as { id: string }).id);
    const result = await adminWrite(req, async (tx, user) => {
      await requireManagedStaff(tx, user, id);
      const target = await protectLastAdmin(tx, id);
      insist(
        ["active", "pending_setup"].includes(target.status),
        409,
        "ACCOUNT_DISABLED",
        "Restore this account before issuing a credential link.",
      );
      const purpose = target.status === "pending_setup" ? "setup" : "reset";
      const value = await issueToken(tx, id, purpose, user.id);
      await audit(
        tx,
        user.id,
        id,
        "staff.credential_link_issued",
        { purpose },
        req.id,
      );
      return { value, purpose };
    });
    return {
      setupUrl:
        options.origin + "/" + result.purpose + "#token=" + result.value,
      expiresInMinutes: 30,
    };
  });
  app.post("/api/v1/admin/users/:id/revoke-sessions", async (req) => {
    const id = z.uuid().parse((req.params as { id: string }).id);
    await adminWrite(req, async (tx, user) => {
      await requireManagedStaff(tx, user, id);
      await protectLastAdmin(tx, id);
      await revoke(tx, id);
      await audit(tx, user.id, id, "staff.sessions_revoked", {}, req.id);
    });
    return { ok: true };
  });
  await registerInventory(app, db, authenticated);
  await registerDashboard(app, db, authenticated);
  await registerCollections(app, db, authenticated);
  await registerRiderSafety(app, db, authenticated, options);
  await registerOrders(
    app,
    db,
    authenticated,
    options.assets || options.assetsRoot,
    options.origin,
    options.codeSecret,
    options.backgroundCleanup,
  );
  return app;
}
