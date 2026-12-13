import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { database, migrate } from "@accadio/database";
import { config, root } from "./config.js";
import {
  lockAccess,
  provision,
  insist,
  recoverAdmin,
  issueToken,
  audit,
} from "./service.js";
import { usernameSchema } from "./security.js";
import { recoverUsingLocalApi } from "./local-control.js";
const command = process.argv[2];
async function writeLink(
  username: string,
  purpose: "setup" | "reset",
  token: string,
) {
  await mkdir(resolve(root, ".local"), { recursive: true });
  await writeFile(
    resolve(root, ".local/initial-admin.txt"),
    `ACCADIO private Admin credential link\nUsername: ${username}\nSingle-use link (expires in 30 minutes):\n${config.origin}/${purpose}#token=${token}\n\nKeep this file private and remove it after use.\n`,
    { mode: 0o600 },
  );
  console.log("Open .local/initial-admin.txt for the private credential link.");
}
async function main() {
  if (command === "local" || command === "branches")
    insist(
      !config.url && !config.production,
      400,
      "LOCAL_ONLY",
      "setup:local only operates on the isolated local database.",
    );
  if (command === "recover" && !config.url && !config.production) {
    const username = usernameSchema.parse(process.argv[3] || "admin");
    const result = await recoverUsingLocalApi(config.path, username);
    if (result) {
      await writeLink(username, result.purpose, result.token);
      return;
    }
  }
  const db = await database({
    url: config.directUrl || config.url,
    path: config.path,
  });
  try {
    await migrate(db);
    if (command === "branches") {
      const ownerName = usernameSchema.parse(process.argv[3] || "admin");
      const links = await db.transaction(async (tx) => {
        await lockAccess(tx);
        const owner = (
          await tx.query(
            "SELECT id FROM users WHERE username_normalized=$1 AND role_id='owner' AND status='active'",
            [ownerName.toLowerCase()],
          )
        ).rows[0];
        insist(
          owner,
          409,
          "OWNER_REQUIRED",
          "Choose the existing active Owner username.",
        );
        const units = (
          await tx.query(
            "SELECT b.code,r.branch_id FROM receiving_branches r JOIN brands b ON b.id=r.brand_id ORDER BY b.code",
          )
        ).rows;
        const result: string[] = [];
        for (const unit of units) {
          const username = unit.code + ".admin";
          let user = (
            await tx.query("SELECT * FROM users WHERE username_normalized=$1", [
              username,
            ])
          ).rows[0];
          let token: string | null = null;
          if (!user) {
            const created = await provision(
              tx,
              {
                username,
                displayName: unit.code.toUpperCase() + " Branch Admin",
                role: "admin",
                workplaceId: unit.branch_id,
                scopes: [],
              },
              owner.id,
            );
            token = created.token;
            user = {
              id: created.id,
              status: "pending_setup",
              role_id: "admin",
              workplace_id: unit.branch_id,
            };
          }
          insist(
            user.role_id === "admin" && user.workplace_id === unit.branch_id,
            409,
            "ACCOUNT_CONFLICT",
            "Reserved branch username belongs to another account.",
          );
          if (user.status === "pending_setup" && !token)
            token = await issueToken(tx, user.id, "setup", owner.id);
          result.push(
            username +
              "\n" +
              (token
                ? config.origin + "/setup#token=" + token
                : "Existing account preserved. Owner can issue a credential link from Team & access."),
          );
          await audit(tx, owner.id, user.id, "staff.branch_admin_setup", {
            workplaceId: unit.branch_id,
          });
        }
        return result;
      });
      await mkdir(resolve(root, ".local"), { recursive: true });
      await writeFile(
        resolve(root, ".local/branch-admin-setup.txt"),
        "Private branch Admin setup links (single-use, expire in 30 minutes)\n\n" +
          links.join("\n\n") +
          "\n\nKeep private and remove after use.\n",
        { mode: 0o600 },
      );
      console.log(
        "Branch Admins configured. Open .local/branch-admin-setup.txt privately. Existing passwords were preserved.",
      );
    } else if (command === "local" || command === "bootstrap") {
      if (command === "local") {
        insist(
          !config.url && !config.production,
          400,
          "LOCAL_ONLY",
          "setup:local only operates on the isolated local database.",
        );
        await db.transaction(async (tx) => {
          // Migration 012 configures the single ACCADIO business context.
        });
      }
      const username = usernameSchema.parse(process.argv[3] || "admin");
      const displayName = process.argv[4] || "Workspace Owner";
      const result = await db.transaction(async (tx) => {
        await lockAccess(tx);
        const exists = await tx.query(
          `SELECT id FROM users WHERE role_id IN ('owner','admin') AND status IN ('active','pending_setup')`,
        );
        if (exists.rows.length) return null;
        const scopes = (
          await tx.query(
            'SELECT brand_id AS "brandId",branch_id AS "branchId" FROM brand_branches WHERE active',
          )
        ).rows as { brandId: string; branchId: string }[];
        return provision(
          tx,
          { username, displayName, role: "owner", scopes },
          null,
        );
      });
      if (result) {
        await writeLink(username, "setup", result.token);
      } else
        console.log(
          "An Owner or Admin already exists. No account or credential was changed.",
        );
    } else if (command === "recover") {
      const username = usernameSchema.parse(process.argv[3] || "admin");
      const result = await recoverAdmin(db, username);
      await writeLink(username, result.purpose, result.token);
    } else if (command === "migrate")
      console.log("Database migrations applied.");
    else throw new Error("Use migrate, local, bootstrap or recover.");
  } finally {
    await db.close();
  }
}
await main().catch((error) => {
  console.error(
    "Admin/database command failed: " +
      (error instanceof Error ? error.message : "Unknown error."),
  );
  process.exitCode = 1;
});
