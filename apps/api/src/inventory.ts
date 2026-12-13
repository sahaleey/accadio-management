import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Database, Connection } from "@accadio/database";
import type {
  StaffSession,
  CakeRecipe,
  IngredientPlan,
} from "@accadio/contracts";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { insist, audit, AppError } from "./service.js";
import { digest } from "./security.js";
type Auth = (
  r: FastifyRequest,
  c?: Connection,
) => Promise<StaffSession & { recent: boolean }>;
const quantity = z.number().int().min(0).max(1000000000),
  positive = quantity.refine(
    (n) => n > 0,
    "Enter a quantity greater than zero.",
  );
const manager = (u: StaffSession) =>
  u.role === "owner" || (u.role === "admin" && !!u.factoryAccess);
const reader = (u: StaffSession) =>
  manager(u) || (u.role === "production" && !!u.factoryAccess);
const idOf = (r: FastifyRequest) =>
  z.uuid().parse((r.params as { id: string }).id);
const itemDto = (r: any) => ({
  id: r.id,
  name: r.name,
  category: r.category,
  unit: r.unit,
  stock: Number(r.stock),
  minimum: Number(r.minimum),
  active: r.active,
  version: r.version,
});
async function recipe(db: Connection, id: string): Promise<CakeRecipe> {
  const r = (
    await db.query("SELECT * FROM inventory_recipes WHERE id=$1", [id])
  ).rows[0];
  insist(r, 404, "RECIPE_NOT_FOUND", "Recipe not found.");
  const items = (
    await db.query(
      "SELECT ri.item_id,ri.quantity,i.name,i.unit FROM inventory_recipe_items ri JOIN inventory_items i ON i.id=ri.item_id WHERE ri.recipe_id=$1 ORDER BY i.name",
      [id],
    )
  ).rows;
  return {
    id: r.id,
    name: r.name,
    flavour: r.flavour,
    yieldGrams: Number(r.yield_grams),
    active: r.active,
    version: r.version,
    items: items.map((i) => ({
      itemId: i.item_id,
      quantity: Number(i.quantity),
      name: i.name,
      unit: i.unit,
    })),
  };
}
async function line(
  db: Connection,
  u: StaffSession,
  orderId: string,
  lineId: string,
  lock = false,
) {
  const r = (
    await db.query(
      `SELECT o.id,o.number,o.status,o.version,o.revision,o.pending_ack_revision,l.quantity,p.assignee_id,p.state FROM orders o JOIN order_lines l ON l.order_id=o.id JOIN order_production_lines p ON p.line_id=l.id JOIN receiving_branches c ON c.brand_id=o.brand_id AND c.factory_id=o.fulfilment_branch_id WHERE o.id=$1 AND l.id=$2 AND o.status<>'draft' ${lock ? "FOR UPDATE OF o,p" : ""}`,
      [orderId, lineId],
    )
  ).rows[0];
  insist(r, 404, "LINE_NOT_FOUND", "Cake line not found in Production.");
  insist(
    manager(u) || (u.role === "production" && r.assignee_id === u.id),
    403,
    "ACTUAL_MAKER_REQUIRED",
    "Only the assigned maker can record ingredient usage.",
  );
  return r;
}
async function plan(
  db: Connection,
  recipeId: string,
  weight: number,
  count: number,
): Promise<IngredientPlan> {
  const r = await recipe(db, recipeId);
  insist(r.active, 409, "RECIPE_INACTIVE", "Choose an active recipe.");
  const items = [];
  for (const i of r.items) {
    const stock = (
      await db.query(
        "SELECT stock,active,category FROM inventory_items WHERE id=$1",
        [i.itemId],
      )
    ).rows[0];
    insist(
      stock.active,
      409,
      "ITEM_INACTIVE",
      i.name + " is inactive. Update the recipe before using it.",
    );
    const total =
      stock.category === "packaging"
        ? BigInt(i.quantity) * BigInt(count)
        : (BigInt(i.quantity) * BigInt(weight) * BigInt(count) +
            BigInt(r.yieldGrams) -
            1n) /
          BigInt(r.yieldGrams);
    insist(
      total <= 1000000000n,
      422,
      "QUANTITY_TOO_LARGE",
      "The scaled recipe exceeds the supported quantity.",
    );
    items.push({
      itemId: i.itemId,
      name: i.name,
      unit: i.unit,
      expected: Number(total),
      stock: Number(stock.stock),
    });
  }
  return {
    recipeId: r.id,
    recipeName: r.name,
    recipeVersion: r.version,
    weightGrams: weight,
    cakeQuantity: count,
    items,
  };
}
export async function registerInventory(
  app: FastifyInstance,
  db: Database,
  auth: Auth,
) {
  // Serializing inventory writers also makes request replay atomic across different stock items.
  async function write<T extends { requestId: string }>(
    req: FastifyRequest,
    name: string,
    input: T,
    allow: (u: StaffSession) => boolean,
    fn: (tx: Connection, u: StaffSession) => Promise<any>,
  ) {
    const initial = await auth(req);
    insist(
      allow(initial),
      403,
      "FORBIDDEN",
      "Your role cannot perform this inventory action.",
    );
    try {
      return await db.transaction(async (tx) => {
        await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [
          initial.id,
        ]);
        await tx.query(
          "LOCK TABLE inventory_commands IN SHARE ROW EXCLUSIVE MODE",
        );
        const u = await auth(req, tx);
        insist(allow(u), 403, "FORBIDDEN", "Your inventory access changed.");
        if (manager(u))
          insist(
            u.recent,
            403,
            "REAUTH_REQUIRED",
            "Confirm your password before changing stock or recipes.",
          );
        const hash = digest(JSON.stringify({ name, input })),
          old = (
            await tx.query(
              "SELECT * FROM inventory_commands WHERE actor_id=$1 AND request_id=$2",
              [u.id, input.requestId],
            )
          ).rows[0];
        if (old) {
          insist(
            old.payload_hash === hash,
            409,
            "REQUEST_REUSED",
            "This request was already used for different inventory details.",
          );
          return old.result;
        }
        const result = await fn(tx, u);
        await tx.query(
          "INSERT INTO inventory_commands(actor_id,request_id,payload_hash,result) VALUES($1,$2,$3,$4)",
          [u.id, input.requestId, hash, JSON.stringify(result)],
        );
        await audit(
          tx,
          u.id,
          null,
          "inventory." + name,
          { requestId: input.requestId, ...result },
          req.id,
        );
        return result;
      });
    } catch (e) {
      if ((e as any).code === "23505")
        throw new AppError(
          409,
          "DUPLICATE_ITEM",
          "An item with that name already exists.",
        );
      throw e;
    }
  }
  app.get("/api/v1/inventory", async (req) => {
    const u = await auth(req);
    insist(
      reader(u),
      403,
      "FORBIDDEN",
      "Inventory is available to management and Production.",
    );
    const items = (
      await db.query(
        "SELECT * FROM inventory_items WHERE $1 OR active ORDER BY name",
        [manager(u)],
      )
    ).rows.map(itemDto);
    const rs = (
      await db.query(
        "SELECT id FROM inventory_recipes WHERE $1 OR active ORDER BY name",
        [manager(u)],
      )
    ).rows;
    return {
      items,
      recipes: await Promise.all(rs.map((r) => recipe(db, r.id))),
    };
  });
  const itemFields = {
    name: z.string().trim().min(1).max(100),
    category: z.enum(["ingredient", "packaging"]),
    unit: z.enum(["g", "ml", "piece"]),
    minimum: quantity,
    active: z.boolean().default(true),
  };
  app.post("/api/v1/inventory/items", async (req) => {
    const d = z
      .object({ requestId: z.uuid(), ...itemFields })
      .strict()
      .parse(req.body);
    return write(req, "item_created", d, manager, async (tx, u) => {
      const id = randomUUID();
      await tx.query(
        "INSERT INTO inventory_items(id,name,normalized_name,category,unit,minimum,active,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          id,
          d.name,
          d.name.toLowerCase(),
          d.category,
          d.unit,
          d.minimum,
          d.active,
          u.id,
        ],
      );
      return { id };
    });
  });
  app.put("/api/v1/inventory/items/:id", async (req) => {
    const id = idOf(req),
      d = z
        .object({
          requestId: z.uuid(),
          expectedVersion: z.number().int().positive(),
          name: itemFields.name,
          minimum: quantity,
          active: z.boolean(),
        })
        .strict()
        .parse(req.body);
    return write(req, "item_updated", { ...d, id }, manager, async (tx) => {
      const row = (
        await tx.query(
          "UPDATE inventory_items SET name=$1,normalized_name=$2,minimum=$3,active=$4,version=version+1 WHERE id=$5 AND version=$6 RETURNING id",
          [
            d.name,
            d.name.toLowerCase(),
            d.minimum,
            d.active,
            id,
            d.expectedVersion,
          ],
        )
      ).rows[0];
      insist(
        row,
        409,
        "STOCK_CHANGED",
        "This item changed. Refresh before editing it.",
      );
      return { id };
    });
  });
  app.post("/api/v1/inventory/items/:id/movements", async (req) => {
    const id = idOf(req),
      d = z
        .object({
          requestId: z.uuid(),
          expectedVersion: z.number().int().positive(),
          kind: z.enum(["purchase", "count", "waste"]),
          quantity,
          notes: z.string().trim().min(1).max(500),
          supplier: z.string().trim().max(120).default(""),
          reference: z.string().trim().max(120).default(""),
          confirmed: z.literal(true),
        })
        .strict()
        .parse(req.body);
    return write(
      req,
      "stock_recorded",
      { ...d, id },
      manager,
      async (tx, u) => {
        const r = (
          await tx.query(
            "SELECT * FROM inventory_items WHERE id=$1 FOR UPDATE",
            [id],
          )
        ).rows[0];
        insist(
          r && r.active,
          409,
          "ITEM_INACTIVE",
          "Choose an active stock item.",
        );
        insist(
          r.version === d.expectedVersion,
          409,
          "STOCK_CHANGED",
          "Stock changed. Refresh and count again.",
        );
        const delta =
          d.kind === "count"
            ? d.quantity - Number(r.stock)
            : d.kind === "waste"
              ? -d.quantity
              : d.quantity;
        insist(
          delta !== 0,
          422,
          "NO_STOCK_CHANGE",
          "This entry does not change stock.",
        );
        const balance = Number(r.stock) + delta;
        insist(
          balance >= 0,
          409,
          "INSUFFICIENT_STOCK",
          "This would make stock negative. Record the correct purchase or count first.",
        );
        insist(
          balance <= 1000000000000,
          422,
          "STOCK_TOO_LARGE",
          "This entry exceeds the stock quantity limit.",
        );
        await tx.query(
          "UPDATE inventory_items SET stock=$1,version=version+1 WHERE id=$2",
          [balance, id],
        );
        const movementId = randomUUID();
        await tx.query(
          "INSERT INTO inventory_movements(id,item_id,kind,delta,balance,wasted,supplier,reference,notes,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
          [
            movementId,
            id,
            d.kind,
            delta,
            balance,
            d.kind === "waste" ? d.quantity : 0,
            d.supplier,
            d.reference,
            d.notes,
            u.id,
          ],
        );
        return { id: movementId, itemId: id, balance };
      },
    );
  });
  const recipeFields = {
    name: z.string().trim().min(1).max(100),
    flavour: z.string().trim().min(1).max(100),
    yieldGrams: z.number().int().min(1).max(1000000),
    active: z.boolean().default(true),
    items: z
      .array(z.object({ itemId: z.uuid(), quantity: positive }).strict())
      .min(1)
      .max(80),
  };
  for (const editing of [false, true])
    app.route({
      method: editing ? "PUT" : "POST",
      url: "/api/v1/inventory/recipes" + (editing ? "/:id" : ""),
      handler: async (req) => {
        const id = editing ? idOf(req) : randomUUID(),
          d = z
            .object({
              requestId: z.uuid(),
              expectedVersion: z.number().int().positive().optional(),
              ...recipeFields,
            })
            .strict()
            .parse(req.body);
        return write(
          req,
          editing ? "recipe_updated" : "recipe_created",
          { ...d, ...(editing ? { id } : {}) },
          manager,
          async (tx, u) => {
            insist(
              new Set(d.items.map((i) => i.itemId)).size === d.items.length,
              422,
              "DUPLICATE_INGREDIENT",
              "Use each ingredient only once.",
            );
            for (const i of d.items)
              insist(
                (
                  await tx.query(
                    "SELECT 1 FROM inventory_items WHERE id=$1 AND ($2=false OR active)",
                    [i.itemId, d.active],
                  )
                ).rows.length,
                422,
                "ITEM_INACTIVE",
                "Active recipes require active stock items.",
              );
            if (editing) {
              const row = (
                await tx.query(
                  "UPDATE inventory_recipes SET name=$1,flavour=$2,yield_grams=$3,active=$4,updated_by=$5,version=version+1 WHERE id=$6 AND version=$7 RETURNING id",
                  [
                    d.name,
                    d.flavour,
                    d.yieldGrams,
                    d.active,
                    u.id,
                    id,
                    d.expectedVersion || 0,
                  ],
                )
              ).rows[0];
              insist(
                row,
                409,
                "RECIPE_CHANGED",
                "This recipe changed. Refresh before editing.",
              );
              await tx.query(
                "DELETE FROM inventory_recipe_items WHERE recipe_id=$1",
                [id],
              );
            } else
              await tx.query(
                "INSERT INTO inventory_recipes(id,name,flavour,yield_grams,active,updated_by) VALUES($1,$2,$3,$4,$5,$6)",
                [id, d.name, d.flavour, d.yieldGrams, d.active, u.id],
              );
            for (const i of d.items)
              await tx.query(
                "INSERT INTO inventory_recipe_items(recipe_id,item_id,quantity) VALUES($1,$2,$3)",
                [id, i.itemId, i.quantity],
              );
            return { id };
          },
        );
      },
    });
  app.get("/api/v1/inventory/movements", async (req) => {
    const u = await auth(req);
    insist(
      manager(u),
      403,
      "FORBIDDEN",
      "Only management can inspect the complete stock ledger.",
    );
    const q = z
      .object({
        page: z.coerce.number().int().min(1).max(10000).default(1),
        itemId: z.uuid().optional(),
      })
      .parse(req.query);
    const where = "($1::uuid IS NULL OR m.item_id=$1)";
    const total = Number(
      (
        await db.query(
          `SELECT count(*) FROM inventory_movements m WHERE ${where}`,
          [q.itemId || null],
        )
      ).rows[0].count,
    );
    const rows = (
      await db.query(
        `SELECT m.*,i.name,i.unit,u.display_name AS actor,s.order_id,o.number FROM inventory_movements m JOIN inventory_items i ON i.id=m.item_id JOIN users u ON u.id=m.actor_id LEFT JOIN inventory_usages s ON s.id=m.usage_id LEFT JOIN orders o ON o.id=s.order_id WHERE ${where} ORDER BY m.created_at DESC,m.id LIMIT 30 OFFSET $2`,
        [q.itemId || null, (q.page - 1) * 30],
      )
    ).rows;
    return {
      total,
      page: q.page,
      movements: rows.map((r) => ({
        id: r.id,
        itemId: r.item_id,
        name: r.name,
        unit: r.unit,
        kind: r.kind,
        delta: Number(r.delta),
        balance: Number(r.balance),
        used: Number(r.used),
        wasted: Number(r.wasted),
        supplier: r.supplier,
        reference: r.reference,
        notes: r.notes,
        actor: r.actor,
        at: new Date(r.created_at).toISOString(),
        orderId: r.order_id,
        orderNumber: r.number,
      })),
    };
  });
  const route = "/api/v1/orders/:id/lines/:lineId/ingredients";
  const ids = (r: FastifyRequest) =>
    z.object({ id: z.uuid(), lineId: z.uuid() }).parse(r.params);
  app.get(route, async (req) => {
    const u = await auth(req),
      p = ids(req);
    insist(reader(u), 403, "FORBIDDEN", "Production access required.");
    await line(db, u, p.id, p.lineId);
    const rows = (
      await db.query(
        "SELECT s.*,u.display_name AS maker FROM inventory_usages s JOIN users u ON u.id=s.maker_id WHERE order_id=$1 AND line_id=$2 ORDER BY s.created_at DESC,s.id",
        [p.id, p.lineId],
      )
    ).rows;
    return {
      usages: rows.map((r) => ({
        id: r.id,
        revision: r.revision,
        maker: r.maker,
        notes: r.notes,
        at: new Date(r.created_at).toISOString(),
        snapshot: r.snapshot,
      })),
    };
  });
  app.post(route + "/plan", async (req) => {
    const u = await auth(req),
      p = ids(req),
      d = z
        .object({
          recipeId: z.uuid(),
          weightGrams: z.number().int().min(1).max(1000000),
        })
        .strict()
        .parse(req.body);
    insist(reader(u), 403, "FORBIDDEN", "Production access required.");
    const row = await line(db, u, p.id, p.lineId);
    return plan(db, d.recipeId, d.weightGrams, Number(row.quantity));
  });
  app.post(route, async (req) => {
    const p = ids(req),
      d = z
        .object({
          requestId: z.uuid(),
          expectedVersion: z.number().int().positive(),
          recipeId: z.uuid(),
          recipeVersion: z.number().int().positive(),
          weightGrams: z.number().int().min(1).max(1000000),
          notes: z.string().trim().max(500).default(""),
          confirmed: z.literal(true),
          actual: z
            .array(
              z
                .object({ itemId: z.uuid(), used: quantity, wasted: quantity })
                .strict(),
            )
            .min(1)
            .max(80),
        })
        .strict()
        .parse(req.body);
    return write(
      req,
      "usage_recorded",
      { ...d, ...p },
      (u) =>
        u.role === "production" && u.permissions.includes("production.record"),
      async (tx, u) => {
        const row = await line(tx, u, p.id, p.lineId, true);
        insist(
          !row.pending_ack_revision,
          409,
          "REVISION_ACK_REQUIRED",
          "Production must acknowledge the current inscription revision before recording ingredient usage.",
        );
        insist(
          row.status === "preparing" && row.state !== "released",
          409,
          "PRODUCTION_STATE",
          "Record actual ingredient usage while this cake is in preparation.",
        );
        insist(
          row.version === d.expectedVersion,
          409,
          "VERSION_CONFLICT",
          "This order changed. Reload before confirming usage.",
        );
        const expected = await plan(
          tx,
          d.recipeId,
          d.weightGrams,
          Number(row.quantity),
        );
        insist(
          expected.recipeVersion === d.recipeVersion,
          409,
          "RECIPE_CHANGED",
          "The recipe changed. Calculate and review it again.",
        );
        insist(
          d.actual.length === expected.items.length &&
            new Set(d.actual.map((i) => i.itemId)).size === d.actual.length &&
            d.actual.every((i) =>
              expected.items.some((e) => e.itemId === i.itemId),
            ),
          422,
          "INGREDIENT_MISMATCH",
          "Confirm each ingredient in this recipe exactly once.",
        );
        insist(
          d.actual.some((i) => i.used + i.wasted > 0),
          422,
          "EMPTY_USAGE",
          "Record the ingredients actually used or wasted.",
        );
        const previous = (
          await tx.query(
            "SELECT 1 FROM inventory_usages WHERE order_id=$1 AND line_id=$2",
            [p.id, p.lineId],
          )
        ).rows.length;
        insist(
          !previous || d.notes,
          422,
          "ADDITIONAL_USAGE_REASON",
          "Usage was already recorded. Explain this additional batch or rework.",
        );
        const usageId = randomUUID();
        await tx.query(
          "INSERT INTO inventory_usages(id,order_id,line_id,revision,recipe_id,recipe_version,maker_id,snapshot,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [
            usageId,
            p.id,
            p.lineId,
            row.revision,
            d.recipeId,
            d.recipeVersion,
            u.id,
            JSON.stringify({ ...expected, actual: d.actual }),
            d.notes,
          ],
        );
        for (const actual of [...d.actual].sort((a, b) =>
          a.itemId.localeCompare(b.itemId),
        )) {
          const total = actual.used + actual.wasted;
          if (!total) continue;
          const stock = (
            await tx.query(
              "SELECT * FROM inventory_items WHERE id=$1 FOR UPDATE",
              [actual.itemId],
            )
          ).rows[0];
          insist(
            stock.active && Number(stock.stock) >= total,
            409,
            "INSUFFICIENT_STOCK",
            stock.name +
              " has insufficient stock. No ingredients were deducted.",
          );
          const balance = Number(stock.stock) - total;
          await tx.query(
            "UPDATE inventory_items SET stock=$1,version=version+1 WHERE id=$2",
            [balance, actual.itemId],
          );
          await tx.query(
            "INSERT INTO inventory_movements(id,item_id,kind,delta,balance,used,wasted,notes,usage_id,actor_id) VALUES($1,$2,'production',$3,$4,$5,$6,$7,$8,$9)",
            [
              randomUUID(),
              actual.itemId,
              -total,
              balance,
              actual.used,
              actual.wasted,
              d.notes || "Confirmed cake preparation",
              usageId,
              u.id,
            ],
          );
        }
        await tx.query(
          "UPDATE orders SET version=version+1,updated_at=now(),updated_by=$1 WHERE id=$2",
          [u.id, p.id],
        );
        await tx.query(
          "INSERT INTO order_events(id,order_id,actor_id,action,revision,resulting_version,note) VALUES($1,$2,$3,'ingredients_used',$4,$5,$6)",
          [
            randomUUID(),
            p.id,
            u.id,
            row.revision,
            row.version + 1,
            "Actual ingredients and wastage recorded against " +
              expected.recipeName +
              ".",
          ],
        );
        return { id: usageId };
      },
    );
  });
}
