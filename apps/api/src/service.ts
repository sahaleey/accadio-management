import { randomUUID } from "node:crypto";
import type { Connection, Database } from "@accadio/database";
import type {
  Role,
  Scope,
  StaffSession,
  StaffMember,
} from "@accadio/contracts";
import { digest, secret } from "./security.js";

export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
export function insist(
  value: unknown,
  status: number,
  code: string,
  message: string,
): asserts value {
  if (!value) throw new AppError(status, code, message);
}
export async function audit(
  db: Connection,
  actor: string | null,
  target: string | null,
  event: string,
  metadata: Record<string, unknown> = {},
  requestId?: string,
  outcome = "success",
) {
  await db.query(
    "INSERT INTO audit_events(id,actor_id,target_user_id,event_type,outcome,request_id,metadata) VALUES($1,$2,$3,$4,$5,$6,$7)",
    [
      randomUUID(),
      actor,
      target,
      event,
      outcome,
      requestId || null,
      JSON.stringify(metadata),
    ],
  );
}
export async function lockAccess(db: Connection) {
  await db.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE");
}
export async function scopesFor(
  db: Connection,
  userId: string,
): Promise<Scope[]> {
  const result = await db.query(
    `SELECT b.id AS "brandId", r.id AS "branchId", b.name AS brand, r.name AS branch,r.kind FROM effective_user_scopes s JOIN brands b ON b.id=s.brand_id JOIN branches r ON r.id=s.branch_id JOIN brand_branches bb ON bb.brand_id=b.id AND bb.branch_id=r.id WHERE s.user_id=$1 AND b.active AND r.active AND bb.active ORDER BY b.name,r.kind,r.name`,
    [userId],
  );
  return result.rows as Scope[];
}
export async function readSession(
  db: Connection,
  token: string | undefined,
): Promise<(StaffSession & { sessionId: string; recent: boolean }) | null> {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const result = await db.query(
    `SELECT u.id,u.username,u.display_name AS "displayName",u.role_id AS role,u.workplace_id AS "workplaceId",EXISTS(SELECT 1 FROM branches w WHERE w.id=u.workplace_id AND w.kind='factory') AS "factoryAccess",s.id AS "sessionId",s.expires_at AS "expiresAt",s.reauthenticated_at > now()-interval '5 minutes' AS recent FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND s.idle_expires_at>now() AND u.status='active'`,
    [digest(token)],
  );
  if (!result.rows[0]) return null;
  const row = result.rows[0];
  const scopes = await scopesFor(db, row.id);
  const permissions = await db.query(
    "SELECT permission_code FROM role_permissions WHERE role_id=$1 ORDER BY permission_code",
    [row.role],
  );
  return {
    ...row,
    expiresAt: new Date(row.expiresAt).toISOString(),
    scopes,
    permissions: permissions.rows.map((p) => p.permission_code),
    homePath:
      !scopes.length && row.role !== "owner"
        ? "/access-pending"
        : "/" + row.role,
    recent: !!row.recent,
  } as StaffSession & { sessionId: string; recent: boolean };
}
export function publicSession(user: StaffSession): StaffSession {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    workplaceId: user.workplaceId,
    factoryAccess: user.factoryAccess,
    scopes: user.scopes,
    permissions: user.permissions,
    homePath: user.homePath,
    expiresAt: user.expiresAt,
  };
}
export async function newSession(db: Connection, userId: string) {
  const token = secret();
  await db.query(
    `INSERT INTO sessions(id,token_hash,user_id,expires_at,idle_expires_at,reauthenticated_at) VALUES($1,$2,$3,now()+interval '8 hours',now()+interval '60 minutes',now())`,
    [randomUUID(), digest(token), userId],
  );
  return token;
}
export async function revoke(db: Connection, userId: string) {
  await db.query(
    "UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL",
    [userId],
  );
}
export async function recoverAdmin(db: Database, username: string) {
  return db.transaction(async (tx) => {
    await lockAccess(tx);
    const row = (
      await tx.query(
        `SELECT id,status FROM users WHERE username_normalized=$1 AND role_id IN ('owner','admin')`,
        [username.toLowerCase()],
      )
    ).rows[0];
    insist(
      row && ["active", "pending_setup"].includes(row.status),
      409,
      "ACCOUNT_STATE",
      "Recovery requires an active or pending Owner or Admin.",
    );
    const purpose = row.status === "pending_setup" ? "setup" : "reset";
    const token = await issueToken(tx, row.id, purpose, null);
    await audit(tx, null, row.id, "auth.offline_recovery_requested", {
      purpose,
    });
    return { purpose, token } as { purpose: "setup" | "reset"; token: string };
  });
}
export async function issueToken(
  db: Connection,
  userId: string,
  purpose: "setup" | "reset",
  actor: string | null,
) {
  await db.query(
    "UPDATE credential_tokens SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL",
    [userId],
  );
  const token = secret();
  await db.query(
    `INSERT INTO credential_tokens(id,user_id,token_hash,purpose,expires_at,created_by) VALUES($1,$2,$3,$4,now()+interval '30 minutes',$5)`,
    [randomUUID(), userId, digest(token), purpose, actor],
  );
  return token;
}
export async function replaceScopes(
  db: Connection,
  userId: string,
  scopes: { brandId: string; branchId: string }[],
  actor: string | null,
) {
  for (const scope of scopes) {
    const valid = await db.query(
      "SELECT 1 FROM brand_branches WHERE brand_id=$1 AND branch_id=$2 AND active",
      [scope.brandId, scope.branchId],
    );
    insist(
      valid.rows.length,
      422,
      "ACCADIO_ONLY",
      "Choose an active branch and factory assignment.",
    );
  }
  const unique = new Set(scopes.map((s) => s.brandId + ":" + s.branchId));
  insist(
    unique.size === scopes.length,
    422,
    "INVALID_SCOPES",
    "Remove duplicate access assignments.",
  );
  await db.query("DELETE FROM user_scopes WHERE user_id=$1", [userId]);
  for (const scope of scopes)
    await db.query(
      "INSERT INTO user_scopes(user_id,brand_id,branch_id,granted_by) VALUES($1,$2,$3,$4)",
      [userId, scope.brandId, scope.branchId, actor],
    );
}
export async function staffDto(
  db: Connection,
  row: Record<string, any>,
): Promise<StaffMember> {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role_id,
    workplaceId: row.workplace_id,
    status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    scopes: await scopesFor(db, row.id),
  };
}
export async function protectLastAdmin(
  db: Connection,
  id: string,
  nextRole?: Role,
  nextStatus?: string,
) {
  const target = (
    await db.query("SELECT * FROM users WHERE id=$1 FOR UPDATE", [id])
  ).rows[0];
  insist(target, 404, "NOT_FOUND", "Employee not found.");
  if (
    target.role_id === "owner" &&
    target.status === "active" &&
    ((nextRole && nextRole !== "owner") ||
      (nextStatus && nextStatus !== "active"))
  ) {
    const others = await db.query(
      "SELECT id FROM users WHERE role_id='owner' AND status='active' AND id<>$1",
      [id],
    );
    insist(
      others.rows.length,
      409,
      "LAST_OWNER",
      "Keep at least one active Owner before changing this account.",
    );
  }
  return target;
}
export async function provision(
  db: Connection,
  input: {
    username: string;
    displayName: string;
    role: Role;
    workplaceId?: string;
    scopes: { brandId: string; branchId: string }[];
  },
  actor: string | null,
) {
  const adminBrand = null;
  const workplaceId =
    input.workplaceId ||
    (await db.query("SELECT branch_id FROM business_context")).rows[0]
      .branch_id;
  const id = randomUUID();
  await db.query(
    `INSERT INTO users(id,username,username_normalized,display_name,role_id,status,created_by,admin_brand_id,workplace_id) VALUES($1,$2,$3,$4,$5,'pending_setup',$6,$7,$8)`,
    [
      id,
      input.username,
      input.username.toLowerCase(),
      input.displayName,
      input.role,
      actor,
      adminBrand,
      workplaceId,
    ],
  );
  await db.query("INSERT INTO credentials(user_id) VALUES($1)", [id]);
  await replaceScopes(db, id, input.scopes, actor);
  const token = await issueToken(db, id, "setup", actor);
  await audit(db, actor, id, "staff.provisioned", {
    role: input.role,
    scopes: input.scopes,
  });
  return { id, token };
}
export async function rateLimit(
  db: Database,
  category: string,
  key: string,
  limit: number,
) {
  const row = (
    await db.query(
      `INSERT INTO auth_rate_limits(key_hash,category,expires_at) VALUES($1,$2,now()+interval '15 minutes') ON CONFLICT(key_hash) DO UPDATE SET count=CASE WHEN auth_rate_limits.expires_at<=now() THEN 1 ELSE auth_rate_limits.count+1 END, window_start=CASE WHEN auth_rate_limits.expires_at<=now() THEN now() ELSE auth_rate_limits.window_start END, expires_at=CASE WHEN auth_rate_limits.expires_at<=now() THEN now()+interval '15 minutes' ELSE auth_rate_limits.expires_at END RETURNING count`,
      [digest(category + ":" + key), category],
    )
  ).rows[0];
  insist(
    row.count <= limit,
    429,
    "RATE_LIMITED",
    "Too many attempts. Try again in 15 minutes.",
  );
}

// Management is company-wide; only Owner may appoint or manage other management accounts.
export function validateDelegation(
  actor: StaffSession,
  role: Role,
  _scopes: { brandId: string; branchId: string }[],
) {
  if (actor.role === "owner") return;
  insist(
    !["owner", "admin"].includes(role),
    403,
    "OWNER_REQUIRED",
    "Only the Owner can appoint or change management roles.",
  );
}
export const managedStaffSql = (actorPosition: number) =>
  `NOT users.retired_unit_account AND EXISTS(SELECT 1 FROM users actor WHERE actor.id=$${actorPosition} AND (actor.role_id='owner' OR (actor.role_id='admin' AND users.role_id NOT IN ('owner','admin') AND users.workplace_id=actor.workplace_id)))`;
export async function requireManagedStaff(
  db: Connection,
  actor: StaffSession,
  id: string,
) {
  const found = await db.query(
    `SELECT users.id FROM users WHERE users.id=$1 AND ${managedStaffSql(2)}`,
    [id, actor.id],
  );
  insist(
    found.rows.length,
    404,
    "NOT_FOUND",
    "Employee not found or managed by the Owner.",
  );
}

export async function delegationWorkplace(
  db: Connection,
  actor: StaffSession,
  role: Role,
  workplaceId?: string,
) {
  const target = workplaceId || actor.workplaceId;
  const valid = await db.query(
    "SELECT id,kind FROM branches WHERE id=$1 AND active",
    [target],
  );
  insist(
    valid.rows.length,
    422,
    "WORKPLACE_REQUIRED",
    "Choose an active branch or factory.",
  );
  insist(
    actor.role === "owner" || target === actor.workplaceId,
    403,
    "OUTSIDE_BRANCH",
    "Manage employees only within your own branch.",
  );
  insist(
    role !== "production" || valid.rows[0].kind === "factory",
    422,
    "FACTORY_ROLE",
    "Production employees belong to the factory.",
  );
  return target!;
}
