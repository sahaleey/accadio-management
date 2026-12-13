import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Connection, Database } from "@accadio/database";
import type { StaffSession, HandoverProof } from "@accadio/contracts";
import type { OrderHelpers } from "./production.js";
import { z } from "zod";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { assetStore, type AssetStore } from "./asset-store.js";

import { insist, AppError, rateLimit } from "./service.js";
import { digest } from "./security.js";
const iso = (v: any) => (v ? new Date(v).toISOString() : null);
function present(r: any, rider = false): HandoverProof {
  return {
    id: r.id,
    kind: r.kind,
    revision: r.revision,
    uploadedBy: r.uploader,
    createdAt: iso(r.created_at)!,
    linkedAt: iso(r.linked_at),
    url: `/api/v1/${rider ? "deliveries" : "orders"}/${r.order_id}/proofs/${r.id}`,
  };
}
export async function proofsFor(
  db: Connection,
  id: string,
  assignmentId?: string,
): Promise<HandoverProof[]> {
  return (
    await db.query(
      `SELECT p.*,u.display_name AS uploader FROM handover_proofs p JOIN users u ON u.id=p.uploaded_by WHERE p.order_id=$1 AND p.linked_at IS NOT NULL ${assignmentId ? "AND p.assignment_id=$2" : ""} ORDER BY p.created_at,p.id`,
      assignmentId ? [id, assignmentId] : [id],
    )
  ).rows.map((r) => present(r, !!assignmentId));
}
// Called inside the existing handover transaction, after all physical/OTP checks.
export async function linkProof(
  tx: Connection,
  u: StaffSession,
  row: Record<string, any>,
  proofId: string | undefined,
  assignmentId?: string,
) {
  if (!proofId) return;
  const proof = (
    await tx.query(
      "SELECT * FROM handover_proofs WHERE id=$1 AND order_id=$2 FOR UPDATE",
      [proofId, row.id],
    )
  ).rows[0];
  insist(
    proof &&
      proof.uploaded_by === u.id &&
      proof.revision === row.revision &&
      proof.linked_at === null &&
      proof.kind === (assignmentId ? "delivery" : "counter") &&
      (assignmentId
        ? proof.assignment_id === assignmentId
        : proof.assignment_id === null) &&
      Date.now() - new Date(proof.created_at).getTime() < 86400000,
    409,
    "PROOF_UNAVAILABLE",
    "Choose a fresh photo uploaded by your account for this revision and assignment.",
  );
  await tx.query("UPDATE handover_proofs SET linked_at=now() WHERE id=$1", [
    proofId,
  ]);
}
type Auth = (req: FastifyRequest, conn?: Connection) => Promise<StaffSession>;
export async function pruneUnusedProofs(
  db: Connection,
  assetsRoot: string | AssetStore,
  onError: () => void = () => {},
) {
  const rows = (
    await db.query(
      "SELECT id,storage_key FROM handover_proofs WHERE linked_at IS NULL AND created_at<now()-interval '1 day' LIMIT 500",
    )
  ).rows;
  let removed = 0;
  for (const row of rows) {
    if (!/^proof-[a-f0-9-]+\.webp$/.test(row.storage_key)) continue;
    try {
      // A proof expires after one day and cannot be linked by handover after that.
      // Keep its record on storage failure so the next cleanup retries deletion.
      await assetStore(assetsRoot)!.remove(row.storage_key);
      await db.query(
        "DELETE FROM handover_proofs WHERE id=$1 AND linked_at IS NULL AND created_at<now()-interval '1 day'",
        [row.id],
      );
      removed++;
    } catch {
      onError();
    }
  }
  return removed;
}
export async function registerProofs(
  app: FastifyInstance,
  db: Database,
  auth: Auth,
  h: OrderHelpers,
  assetsRoot?: string | AssetStore,
  backgroundCleanup = true,
) {
  // Only abandoned uploads expire. Confirmed handover evidence is retained.
  let timer: ReturnType<typeof setInterval> | undefined;
  let pruning: Promise<void> = Promise.resolve();
  app.addHook("onReady", async () => {
    if (!assetsRoot || !backgroundCleanup) return;
    const prune = () => {
      pruning = pruning
        .then(async () => {
          await pruneUnusedProofs(db, assetsRoot, () =>
            app.log.error("Expired handover photo cleanup failed"),
          );
        })
        .catch(() => {
          app.log.error("Handover photo retention cleanup failed");
        });
    };
    prune();
    timer = setInterval(prune, 3600000);
    timer.unref();
  });
  app.addHook("preClose", async () => {
    if (timer) clearInterval(timer);
    await pruning;
  });
  const roles = (u: StaffSession, rider: boolean) =>
    insist(
      rider
        ? u.role === "rider" && u.permissions.includes("delivery.own")
        : ["owner", "admin", "packing"].includes(u.role) &&
            u.permissions.includes("orders.read"),
      403,
      "PROOF_ACCESS",
      "Handover photos are restricted to authorized management, Packing and the assigned Rider.",
    );
  async function target(
    tx: Connection,
    u: StaffSession,
    id: string,
    rider: boolean,
  ) {
    roles(u, rider);
    if (!rider) return h.find(tx, u, id, true);
    const row = (
      await tx.query(
        `SELECT o.*,d.id AS assignment_id,d.custody_at FROM orders o JOIN order_dispatch_assignments d ON d.order_id=o.id WHERE o.id=$2 AND d.rider_id=$1 AND d.ended_at IS NULL AND ${h.scopeSql(1)} FOR UPDATE OF o`,
        [u.id, id],
      )
    ).rows[0];
    insist(
      row,
      404,
      "DELIVERY_NOT_FOUND",
      "Delivery not found in your assignments.",
    );
    return row;
  }
  for (const rider of [false, true]) {
    const path = `/api/v1/${rider ? "deliveries" : "orders"}/:id/proofs`;
    app.post(path, { bodyLimit: 4400000 }, async (req) => {
      const initial = await auth(req);
      roles(initial, rider);
      insist(
        assetsRoot,
        503,
        "STORAGE_UNAVAILABLE",
        "Private photo storage is not configured. You may continue without an optional photo.",
      );
      const id = z.uuid().parse((req.params as { id: string }).id);
      const input = z
        .object({
          requestId: z.uuid(),
          expectedVersion: z.number().int().min(1),
          mime: z.enum(["image/jpeg", "image/png", "image/webp"]),
          data: z
            .string()
            .min(1)
            .max(4194304)
            .regex(/^[A-Za-z0-9+/]*={0,2}$/),
        })
        .strict()
        .parse(req.body);
      await rateLimit(db, "handover-photo", initial.id, 40);
      const bytes = Buffer.from(input.data, "base64");
      const signature = bytes.subarray(0, 12);
      const detected = signature
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        ? "image/png"
        : signature[0] === 255 && signature[1] === 216 && signature[2] === 255
          ? "image/jpeg"
          : signature.toString("ascii", 0, 4) === "RIFF" &&
              signature.toString("ascii", 8, 12) === "WEBP"
            ? "image/webp"
            : null;
      insist(
        detected === input.mime,
        415,
        "INVALID_IMAGE",
        "Choose a JPEG, PNG or WebP photo matching its declared format.",
      );
      insist(
        bytes.length > 0 && bytes.length <= 3145728,
        413,
        "IMAGE_SIZE",
        "Choose a photo up to 3 MB.",
      );
      const hash = digest(
        h.canonical({
          id,
          rider,
          payload: { ...input, data: digest(bytes.toString("base64")) },
        }),
      );
      let normalized: Buffer;
      try {
        const image = sharp(bytes, {
            limitInputPixels: 20000000,
            animated: false,
            failOn: "error",
          }),
          meta = await image.metadata();
        insist(
          (
            {
              jpeg: "image/jpeg",
              png: "image/png",
              webp: "image/webp",
            } as Record<string, string>
          )[meta.format || ""] === input.mime &&
            (!meta.pages || meta.pages === 1),
          415,
          "INVALID_IMAGE",
          "Choose a single JPEG, PNG or WebP photo matching its declared format.",
        );
        normalized = await image
          .rotate()
          .resize({
            width: 1600,
            height: 1600,
            fit: "inside",
            withoutEnlargement: true,
          })
          .webp({ quality: 85 })
          .toBuffer();
      } catch (e) {
        if (e instanceof AppError) throw e;
        throw new AppError(
          415,
          "INVALID_IMAGE",
          "This photo could not be decoded. Choose a valid JPEG, PNG or WebP.",
        );
      }
      let written: string | undefined;
      try {
        return await db.transaction(async (tx) => {
          await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
            initial.id,
          ]);
          const u = await auth(req, tx),
            row = await target(tx, u, id, rider);
          const previous = (
            await tx.query(
              "SELECT p.*,u.display_name AS uploader FROM handover_proofs p JOIN users u ON u.id=p.uploaded_by WHERE p.uploaded_by=$1 AND p.request_id=$2",
              [u.id, input.requestId],
            )
          ).rows[0];
          if (previous) {
            insist(
              previous.payload_hash === hash,
              409,
              "REQUEST_REUSED",
              "This photo request was already used for different content.",
            );
            return present(previous, rider);
          }
          insist(
            row.version === input.expectedVersion,
            409,
            "VERSION_CONFLICT",
            "This order changed. Reload before attaching a handover photo.",
          );
          insist(
            rider
              ? row.type === "delivery" &&
                  row.status === "arrived" &&
                  row.custody_at
              : row.type !== "delivery" &&
                  row.status === "verified" &&
                  u.permissions.includes("packing.manage"),
            409,
            "PROOF_STATE",
            "Take the optional photo at recipient handover: after Rider arrival or verified counter/branch preparation.",
          );
          insist(
            Number(
              (
                await tx.query(
                  "SELECT count(*) AS count FROM handover_proofs WHERE order_id=$1 AND uploaded_by=$2 AND linked_at IS NULL AND created_at>now()-interval '1 day'",
                  [id, u.id],
                )
              ).rows[0].count,
            ) < 10,
            409,
            "PHOTO_LIMIT",
            "Too many unused photos for this order. Continue with an existing photo or omit the optional photo.",
          );
          const proofId = randomUUID(),
            key = "proof-" + proofId + ".webp";
          await assetStore(assetsRoot)!.write(key, normalized);
          written = key;
          const proof = (
            await tx.query(
              "INSERT INTO handover_proofs(id,order_id,revision,kind,assignment_id,storage_key,mime,byte_size,uploaded_by,request_id,payload_hash) VALUES($1,$2,$3,$4,$5,$6,'image/webp',$7,$8,$9,$10) RETURNING *",
              [
                proofId,
                id,
                row.revision,
                rider ? "delivery" : "counter",
                rider ? row.assignment_id : null,
                key,
                normalized.length,
                u.id,
                input.requestId,
                hash,
              ],
            )
          ).rows[0];
          return present({ ...proof, uploader: u.displayName }, rider);
        });
      } catch (e) {
        if (written)
          await assetStore(assetsRoot)!
            .remove(written)
            .catch(() => {});
        throw e;
      }
    });
    app.get(path + "/:proofId", async (req, reply) => {
      const initial = await auth(req);
      roles(initial, rider);
      const p = z.object({ id: z.uuid(), proofId: z.uuid() }).parse(req.params);
      insist(
        assetsRoot,
        503,
        "STORAGE_UNAVAILABLE",
        "Private photo storage is not configured.",
      );
      const bytes = await db.transaction(async (tx) => {
        await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
          initial.id,
        ]);
        const u = await auth(req, tx),
          row = await target(tx, u, p.id, rider);
        const photo = (
          await tx.query(
            "SELECT * FROM handover_proofs WHERE id=$1 AND order_id=$2",
            [p.proofId, p.id],
          )
        ).rows[0];
        insist(
          photo &&
            (!rider || photo.assignment_id === row.assignment_id) &&
            (photo.linked_at ||
              (photo.uploaded_by === u.id &&
                photo.revision === row.revision &&
                Date.now() - new Date(photo.created_at).getTime() <
                  86400000)) &&
            /^proof-[a-f0-9-]+\.webp$/.test(photo.storage_key),
          404,
          "PROOF_NOT_FOUND",
          "Handover photo not found in your workspace.",
        );
        try {
          return await assetStore(assetsRoot)!.read(photo.storage_key);
        } catch {
          throw new AppError(
            404,
            "PROOF_NOT_FOUND",
            "Handover photo file is unavailable.",
          );
        }
      });
      return reply
        .header("Content-Disposition", 'inline; filename="handover-photo.webp"')
        .header("X-Content-Type-Options", "nosniff")
        .type("image/webp")
        .send(bytes);
    });
  }
}
