"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Boxes, Plus, RefreshCw, BookOpen, AlertTriangle } from "lucide-react";
import {
  stockDisplay,
  stockQuantity,
  stockUnits,
  type StockItem,
  type CakeRecipe,
  type StockUnit,
  type StockMovement,
  type StaffSession,
  type IngredientPlan,
  type IngredientUsage,
  type OrderDetail,
  type ProductionLine,
} from "@accadio/contracts";
import { api } from "../lib/api";
import { Modal, Notice, Submit } from "./ui";
type Catalog = { items: StockItem[]; recipes: CakeRecipe[] };
type Execute = (f: () => Promise<void>) => Promise<void>;
const stamp = (s: string) =>
  new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(new Date(s)) + " IST";
function useRequest() {
  const ref = useRef<{ key: string; id: string } | null>(null);
  return (payload: unknown) => {
    const key = JSON.stringify(payload);
    if (ref.current?.key !== key)
      ref.current = { key, id: crypto.randomUUID() };
    return ref.current.id;
  };
}
export function InventoryScreen({
  user,
  execute,
}: {
  user: StaffSession;
  execute: Execute;
}) {
  const manage = ["owner", "admin"].includes(user.role),
    [data, setData] = useState<Catalog>({ items: [], recipes: [] }),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [tab, setTab] = useState("stock"),
    [search, setSearch] = useState(""),
    [version, setVersion] = useState(0),
    [page, setPage] = useState(1),
    [ledger, setLedger] = useState<{
      total: number;
      movements: StockMovement[];
    } | null>(null),
    [dialog, setDialog] = useState<{
      kind: "item" | "recipe" | "movement";
      item?: StockItem;
      recipe?: CakeRecipe;
    } | null>(null);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    (tab === "ledger"
      ? api<typeof ledger>("/inventory/movements?page=" + page)
      : api<Catalog>("/inventory")
    )
      .then((d) => {
        if (live) {
          if (tab === "ledger") setLedger(d as typeof ledger);
          else setData(d as Catalog);
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [version, tab, page]);
  const low = data.items.filter((i) => i.active && i.stock <= i.minimum);
  return (
    <>
      <div className="section-heading">
        <div>
          <span className="eyebrow">THE INGREDIENTS BEHIND EVERY CAKE</span>
          <h1>Good cakes start here.</h1>
          <p>
            Recipes, ingredients and packaging. Actual stock, carefully
            accounted.
          </p>
        </div>
        <div className="production-line-actions">
          <button
            className="button secondary"
            onClick={() => setVersion((v) => v + 1)}
          >
            <RefreshCw size={17} />
            Refresh
          </button>
          {manage && (
            <button
              className="button primary"
              onClick={() =>
                setDialog({ kind: tab === "recipes" ? "recipe" : "item" })
              }
            >
              <Plus size={17} />
              {tab === "recipes" ? "Add recipe" : "Add stock item"}
            </button>
          )}
        </div>
      </div>
      <Notice message={error} />
      <div className="inventory-overview">
        <div>
          <Boxes size={21} />
          <strong>{data.items.filter((i) => i.active).length}</strong>
          <span>Active stock items</span>
        </div>
        <div>
          <BookOpen size={21} />
          <strong>{data.recipes.filter((r) => r.active).length}</strong>
          <span>Cake recipes</span>
        </div>
        <div className={low.length ? "stock-warning" : ""}>
          <AlertTriangle size={21} />
          <strong>{low.length}</strong>
          <span>At or below minimum</span>
        </div>
      </div>
      <div className="inventory-toolbar">
        <div className="production-line-actions">
          {[
            ["stock", "Stock room"],
            ["recipes", "Cake recipes"],
            ...(manage ? [["ledger", "Stock history"]] : []),
          ].map(([id, label]) => (
            <button
              key={id}
              className={"button " + (tab === id ? "primary" : "secondary")}
              onClick={() => {
                setTab(id);
                setPage(1);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {tab !== "ledger" && (
          <label className="field">
            <span>Find an item or recipe</span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Flour, cream, chocolate…"
            />
          </label>
        )}
      </div>
      {loading ? (
        <p role="status">Loading the stock room…</p>
      ) : tab === "stock" ? (
        <>
          <p className="subtle">
            Ingredients use grams or millilitres. Packaging can use pieces.
            Bookings do not deduct stock; makers confirm actual usage in
            Production.
          </p>
          <div className="inventory-grid">
            {data.items
              .filter((i) =>
                i.name.toLowerCase().includes(search.toLowerCase()),
              )
              .map((i) => (
                <article
                  key={i.id}
                  className={
                    "booking-section stock-card " +
                    (!i.active
                      ? "stock-inactive"
                      : i.stock <= i.minimum
                        ? "stock-low"
                        : "")
                  }
                >
                  <div className="stock-card-title">
                    <span className="eyebrow">{i.category}</span>
                    <span className="status-pill">
                      {!i.active
                        ? "Inactive"
                        : i.stock <= i.minimum
                          ? "Low stock"
                          : "In stock"}
                    </span>
                  </div>
                  <h2>{i.name}</h2>
                  <strong className="stock-quantity">
                    {stockDisplay(i.stock, i.unit)}
                  </strong>
                  <p className="subtle">
                    Minimum {stockDisplay(i.minimum, i.unit)}
                  </p>
                  {manage && (
                    <div className="production-line-actions">
                      <button
                        className="button primary"
                        disabled={!i.active}
                        onClick={() => setDialog({ kind: "movement", item: i })}
                      >
                        Record stock
                      </button>
                      <button
                        className="button secondary"
                        onClick={() => setDialog({ kind: "item", item: i })}
                      >
                        Edit item
                      </button>
                    </div>
                  )}
                </article>
              ))}
          </div>
          {!data.items.length && (
            <section className="booking-section">
              <h2>A fresh start for your stock room.</h2>
              <p>
                Add ingredients and packaging, then record a purchase or an
                opening count. No stock quantities have been invented.
              </p>
            </section>
          )}
        </>
      ) : tab === "recipes" ? (
        <div className="inventory-grid">
          {data.recipes
            .filter((r) =>
              (r.name + " " + r.flavour)
                .toLowerCase()
                .includes(search.toLowerCase()),
            )
            .map((r) => (
              <article className="booking-section" key={r.id}>
                <span className="eyebrow">
                  {r.active ? "CAKE RECIPE" : "INACTIVE RECIPE"} · V{r.version}
                </span>
                <h2>{r.name}</h2>
                <p>
                  {r.flavour} · ingredient yield{" "}
                  {stockDisplay(r.yieldGrams, "g")}
                </p>
                <p className="subtle">
                  Ingredients scale by cake weight and quantity. Packaging
                  scales per cake.
                </p>
                {r.items.map((i) => (
                  <div className="recipe-ingredient" key={i.itemId}>
                    <span>{i.name}</span>
                    <strong>{stockDisplay(i.quantity, i.unit)}</strong>
                  </div>
                ))}
                {manage && (
                  <button
                    className="button secondary"
                    onClick={() => setDialog({ kind: "recipe", recipe: r })}
                  >
                    Edit recipe
                  </button>
                )}
              </article>
            ))}
          {!data.recipes.length && (
            <section className="booking-section">
              <h2>Build your first cake recipe.</h2>
              <p>
                Add stock items first, then define the ingredients for one cake
                at a known weight.
              </p>
            </section>
          )}
        </div>
      ) : (
        <section className="booking-section">
          <h2>Every movement leaves a record.</h2>
          <p className="subtle">
            Purchase receipts, physical count adjustments, wastage and confirmed
            maker usage. Corrections are new entries; earlier records stay
            intact.
          </p>
          {ledger?.movements.map((m) => (
            <div className="stock-history" key={m.id}>
              <div>
                <strong>
                  {m.name} · {m.kind}
                </strong>
                <p>
                  {m.delta > 0 ? "+" : ""}
                  {stockDisplay(m.delta, m.unit)} → balance{" "}
                  {stockDisplay(m.balance, m.unit)}
                </p>
                {m.kind === "production" && (
                  <p>
                    Used {stockDisplay(m.used, m.unit)} · wasted{" "}
                    {stockDisplay(m.wasted, m.unit)}
                  </p>
                )}
                <p className="subtle">
                  {m.actor} · {stamp(m.at)}
                </p>
                <p>{m.notes}</p>
                {m.supplier && (
                  <p>
                    {m.supplier} · {m.reference}
                  </p>
                )}
                {m.orderId && (
                  <Link
                    className="order-reference"
                    href={`/${user.role}/orders/${m.orderId}`}
                  >
                    {m.orderNumber}
                  </Link>
                )}
              </div>
            </div>
          ))}
          {!ledger?.movements.length && <p>No stock movements recorded.</p>}
          <div className="production-line-actions">
            <button
              className="button secondary"
              disabled={page === 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Previous
            </button>
            <span>
              Page {page} · {ledger?.total || 0} movements
            </span>
            <button
              className="button secondary"
              disabled={page * 30 >= (ledger?.total || 0)}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </section>
      )}
      {dialog && (
        <InventoryForm
          {...dialog}
          catalog={data}
          execute={execute}
          close={() => setDialog(null)}
          saved={() => {
            setDialog(null);
            setVersion((v) => v + 1);
          }}
        />
      )}
    </>
  );
}
function InventoryForm({
  kind,
  item,
  recipe,
  catalog,
  execute,
  close,
  saved,
}: {
  kind: "item" | "recipe" | "movement";
  item?: StockItem;
  recipe?: CakeRecipe;
  catalog: Catalog;
  execute: Execute;
  close: () => void;
  saved: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [unit, setUnit] = useState<StockUnit>(item?.unit || "g"),
    [entryUnit, setEntryUnit] = useState<string>(item?.unit || "g"),
    [movement, setMovement] = useState("purchase"),
    [rows, setRows] = useState(
      recipe?.items.map((i) => ({
        itemId: i.itemId,
        quantity: String(i.quantity),
      })) || [
        { itemId: catalog.items.find((i) => i.active)?.id || "", quantity: "" },
      ],
    );
  const request = useRequest();
  return (
    <Modal
      title={
        kind === "movement"
          ? "Record stock movement"
          : kind === "recipe"
            ? recipe
              ? "Edit cake recipe"
              : "Create cake recipe"
            : item
              ? "Edit stock item"
              : "Add stock item"
      }
      onClose={() => {
        if (!busy) close();
      }}
    >
      <Notice message={error} />
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          const f = new FormData(e.currentTarget);
          let payload: Record<string, unknown>,
            path = "",
            method = "POST";
          try {
            if (kind === "item") {
              payload = {
                name: String(f.get("name")),
                minimum: stockQuantity(String(f.get("minimum")), unit, unit),
                active: f.get("active") === "on",
                ...(item
                  ? { expectedVersion: item.version }
                  : { unit, category: f.get("category") }),
              };
              path = "/inventory/items" + (item ? "/" + item.id : "");
              method = item ? "PUT" : "POST";
            } else if (kind === "movement") {
              payload = {
                expectedVersion: item!.version,
                kind: movement,
                quantity: stockQuantity(
                  String(f.get("quantity")),
                  item!.unit,
                  entryUnit,
                ),
                notes: String(f.get("notes")),
                supplier: String(f.get("supplier") || ""),
                reference: String(f.get("reference") || ""),
                confirmed: f.get("confirmed") === "on",
              };
              path = `/inventory/items/${item!.id}/movements`;
            } else {
              payload = {
                name: String(f.get("name")),
                flavour: String(f.get("flavour")),
                yieldGrams: stockQuantity(String(f.get("yield")), "g", "g"),
                active: f.get("active") === "on",
                ...(recipe ? { expectedVersion: recipe.version } : {}),
                items: rows.map((r) => {
                  const i = catalog.items.find((i) => i.id === r.itemId);
                  if (!i) throw new Error("Choose an ingredient.");
                  return {
                    itemId: r.itemId,
                    quantity: stockQuantity(r.quantity, i.unit, i.unit),
                  };
                }),
              };
              path = "/inventory/recipes" + (recipe ? "/" + recipe.id : "");
              method = recipe ? "PUT" : "POST";
            }
          } catch (e) {
            setError((e as Error).message);
            return;
          }
          const input = { ...payload, requestId: request({ path, payload }) };
          setBusy(true);
          try {
            await execute(async () => {
              await api(path, method, input);
              saved();
            });
          } finally {
            setBusy(false);
          }
        }}
      >
        {kind === "movement" ? (
          <>
            <h3>{item!.name}</h3>
            <p className="subtle">
              Current stock {stockDisplay(item!.stock, item!.unit)}. Count
              entries set the physical total; purchases add stock and wastage
              subtracts it.
            </p>
            <label className="field">
              <span>Movement type</span>
              <select
                value={movement}
                onChange={(e) => setMovement(e.target.value)}
              >
                <option value="purchase">Purchase received</option>
                <option value="count">Physical stock count</option>
                <option value="waste">Wastage / spoilage</option>
              </select>
            </label>
            <label className="field">
              <span>{movement === "count" ? "Counted total" : "Quantity"}</span>
              <input
                name="quantity"
                inputMode="decimal"
                required
                placeholder="0"
              />
            </label>
            <label className="field">
              <span>Entry unit</span>
              <select
                value={entryUnit}
                onChange={(e) => setEntryUnit(e.target.value)}
              >
                {(item!.unit === "g"
                  ? ["g", "kg"]
                  : item!.unit === "ml"
                    ? ["ml", "l"]
                    : ["piece"]
                ).map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </label>
            {movement === "purchase" && (
              <>
                <label className="field">
                  <span>Supplier</span>
                  <input name="supplier" maxLength={120} />
                </label>
                <label className="field">
                  <span>Invoice / purchase reference</span>
                  <input name="reference" maxLength={120} />
                </label>
              </>
            )}
            <label className="field">
              <span>Reason / stock notes</span>
              <textarea name="notes" required maxLength={500} />
            </label>
            <label className="scope-option">
              <input type="checkbox" name="confirmed" required />
              <span>
                I checked the physical stock and these quantities are correct.
              </span>
            </label>
          </>
        ) : (
          <>
            <label className="field">
              <span>{kind === "item" ? "Item name" : "Recipe name"}</span>
              <input
                name="name"
                defaultValue={item?.name || recipe?.name || ""}
                required
                maxLength={100}
              />
            </label>
            {kind === "item" ? (
              <>
                {!item && (
                  <>
                    <label className="field">
                      <span>Category</span>
                      <select name="category">
                        <option value="ingredient">Ingredient</option>
                        <option value="packaging">Packaging</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>Stock unit</span>
                      <select
                        value={unit}
                        onChange={(e) => setUnit(e.target.value as StockUnit)}
                      >
                        {Object.entries(stockUnits).map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                <p className="subtle">
                  The stock unit stays fixed after creation to keep all movement
                  records consistent. Opening stock is recorded separately.
                </p>
                <label className="field">
                  <span>Low-stock minimum ({unit})</span>
                  <input
                    name="minimum"
                    inputMode="numeric"
                    defaultValue={item?.minimum || 0}
                    required
                  />
                </label>
              </>
            ) : (
              <>
                <label className="field">
                  <span>Cake flavour</span>
                  <input
                    name="flavour"
                    defaultValue={recipe?.flavour || ""}
                    required
                    maxLength={100}
                  />
                </label>
                <label className="field">
                  <span>Recipe cake weight (grams)</span>
                  <input
                    name="yield"
                    inputMode="numeric"
                    defaultValue={recipe?.yieldGrams || 1000}
                    required
                  />
                </label>
                <p className="subtle">
                  Enter ingredients for one cake of this weight. Packaging
                  quantities are per cake. Actual usage is confirmed separately
                  by the maker.
                </p>
                {rows.map((r, index) => (
                  <div className="recipe-row" key={index}>
                    <label className="field">
                      <span>Ingredient / packaging {index + 1}</span>
                      <select
                        value={r.itemId}
                        onChange={(e) =>
                          setRows(
                            rows.map((x, i) =>
                              i === index
                                ? { ...x, itemId: e.target.value }
                                : x,
                            ),
                          )
                        }
                        required
                      >
                        <option value="">Choose an item</option>
                        {catalog.items.map((i) => (
                          <option key={i.id} value={i.id} disabled={!i.active}>
                            {i.name} ({i.unit}){!i.active ? " · inactive" : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>
                        Recipe quantity (
                        {catalog.items.find((i) => i.id === r.itemId)?.unit ||
                          "base unit"}
                        )
                      </span>
                      <input
                        value={r.quantity}
                        inputMode="numeric"
                        required
                        onChange={(e) =>
                          setRows(
                            rows.map((x, i) =>
                              i === index
                                ? { ...x, quantity: e.target.value }
                                : x,
                            ),
                          )
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className="text-button"
                      disabled={rows.length === 1}
                      onClick={() =>
                        setRows(rows.filter((_, i) => i !== index))
                      }
                    >
                      Remove row
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="button secondary"
                  disabled={rows.length >= 80}
                  onClick={() =>
                    setRows([...rows, { itemId: "", quantity: "" }])
                  }
                >
                  Add ingredient row
                </button>
              </>
            )}
            <label className="scope-option">
              <input
                name="active"
                type="checkbox"
                defaultChecked={item?.active ?? recipe?.active ?? true}
              />
              <span>Active and available for use</span>
            </label>
          </>
        )}
        <Submit busy={busy}>
          {kind === "movement"
            ? "Confirm stock movement"
            : kind === "recipe"
              ? "Save cake recipe"
              : "Save stock item"}
        </Submit>
      </form>
    </Modal>
  );
}
export function IngredientUsagePanel({
  order,
  line,
  onUpdated,
}: {
  order: OrderDetail;
  line: ProductionLine;
  onUpdated: (o: OrderDetail) => void;
}) {
  const [open, setOpen] = useState(false),
    [catalog, setCatalog] = useState<Catalog>({ items: [], recipes: [] }),
    [history, setHistory] = useState<IngredientUsage[]>([]),
    [recipeId, setRecipe] = useState(""),
    [weight, setWeight] = useState("1000"),
    [plan, setPlan] = useState<IngredientPlan | null>(null),
    [actual, setActual] = useState<
      { itemId: string; used: string; wasted: string }[]
    >([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRequest(),
    base = `/orders/${order.id}/lines/${line.lineId}/ingredients`;
  async function launch() {
    setOpen(true);
    setBusy(true);
    setError("");
    setPlan(null);
    try {
      const [c, h] = await Promise.all([
        api<Catalog>("/inventory"),
        api<{ usages: IngredientUsage[] }>(base),
      ]);
      setCatalog(c);
      setRecipe(c.recipes.find((r) => r.active)?.id || "");
      setHistory(h.usages);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button className="button secondary" onClick={launch}>
        Ingredients & stock usage
      </button>
      {open && (
        <Modal
          title="Confirm actual ingredient usage"
          onClose={() => {
            if (!busy) setOpen(false);
          }}
        >
          <Notice message={error} />
          <p className="subtle">
            Only this cake’s assigned maker records actual usage. Used and
            wasted quantities both reduce stock. Booking and recipe calculation
            do not.
          </p>
          {history.map((h) => (
            <details className="stock-history" key={h.id}>
              <summary>
                {h.snapshot.recipeName} · {h.maker} · {stamp(h.at)}
              </summary>
              <p>
                Revision {h.revision} · {h.notes}
              </p>
              {h.snapshot.actual.map((a) => {
                const i = h.snapshot.items.find((i) => i.itemId === a.itemId)!;
                return (
                  <p key={a.itemId}>
                    {i.name}: used {stockDisplay(a.used, i.unit)}, wasted{" "}
                    {stockDisplay(a.wasted, i.unit)}
                  </p>
                );
              })}
            </details>
          ))}
          {order.status === "preparing" && line.state !== "released" ? (
            <>
              <label className="field">
                <span>Recipe</span>
                <select
                  value={recipeId}
                  onChange={(e) => {
                    setRecipe(e.target.value);
                    setPlan(null);
                  }}
                >
                  <option value="">Choose recipe</option>
                  {catalog.recipes
                    .filter((r) => r.active)
                    .map((r) => (
                      <option value={r.id} key={r.id}>
                        {r.name} · {r.flavour}
                      </option>
                    ))}
                </select>
              </label>
              <label className="field">
                <span>Cake weight per cake (grams)</span>
                <input
                  value={weight}
                  inputMode="numeric"
                  onChange={(e) => {
                    setWeight(e.target.value);
                    setPlan(null);
                  }}
                />
              </label>
              <button
                className="button secondary"
                disabled={busy || !recipeId}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  try {
                    const p = await api<IngredientPlan>(
                      base + "/plan",
                      "POST",
                      {
                        recipeId,
                        weightGrams: stockQuantity(weight, "g", "g"),
                      },
                    );
                    setPlan(p);
                    setActual(
                      p.items.map((i) => ({
                        itemId: i.itemId,
                        used: String(i.expected),
                        wasted: "0",
                      })),
                    );
                  } catch (e) {
                    setError((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Calculate expected ingredients
              </button>
              {!catalog.recipes.length && (
                <p className="subtle">
                  An Admin must add a cake recipe first. Existing preparation
                  notes remain available.
                </p>
              )}
              {plan && (
                <form
                  className="stack ingredient-confirmation"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (busy) return;
                    const f = new FormData(e.currentTarget);
                    setBusy(true);
                    setError("");
                    try {
                      const payload = {
                        expectedVersion: order.version,
                        recipeId: plan.recipeId,
                        recipeVersion: plan.recipeVersion,
                        weightGrams: plan.weightGrams,
                        notes: String(f.get("notes") || ""),
                        confirmed: f.get("confirmed") === "on",
                        actual: actual.map((a) => {
                          const i = plan.items.find(
                            (i) => i.itemId === a.itemId,
                          )!;
                          return {
                            itemId: a.itemId,
                            used: stockQuantity(a.used, i.unit, i.unit),
                            wasted: stockQuantity(a.wasted, i.unit, i.unit),
                          };
                        }),
                      };
                      await api(base, "POST", {
                        ...payload,
                        requestId: request(payload),
                      });
                      setOpen(false);
                      onUpdated(await api<OrderDetail>("/orders/" + order.id));
                    } catch (e) {
                      setError((e as Error).message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <h3>
                    {plan.recipeName} · {plan.cakeQuantity} cake(s)
                  </h3>
                  {plan.items.map((i, index) => (
                    <fieldset className="ingredient-actual" key={i.itemId}>
                      <legend>
                        {i.name} ({i.unit})
                      </legend>
                      <p className="subtle">
                        Expected {stockDisplay(i.expected, i.unit)} · in stock{" "}
                        {stockDisplay(i.stock, i.unit)}
                      </p>
                      <label className="field">
                        <span>Actually used ({i.unit})</span>
                        <input
                          value={actual[index].used}
                          required
                          inputMode="numeric"
                          onChange={(e) =>
                            setActual(
                              actual.map((a, n) =>
                                n === index
                                  ? { ...a, used: e.target.value }
                                  : a,
                              ),
                            )
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Wasted ({i.unit})</span>
                        <input
                          value={actual[index].wasted}
                          required
                          inputMode="numeric"
                          onChange={(e) =>
                            setActual(
                              actual.map((a, n) =>
                                n === index
                                  ? { ...a, wasted: e.target.value }
                                  : a,
                              ),
                            )
                          }
                        />
                      </label>
                    </fieldset>
                  ))}
                  <label className="field">
                    <span>Usage / additional batch notes</span>
                    <textarea
                      name="notes"
                      required={history.length > 0}
                      maxLength={500}
                      placeholder={
                        history.length
                          ? "Explain the additional batch or rework."
                          : "Optional batch or lot details."
                      }
                    />
                  </label>
                  <label className="scope-option">
                    <input type="checkbox" name="confirmed" required />
                    <span>
                      I actually used or wasted these quantities for this cake
                      line. Confirming deducts them from stock.
                    </span>
                  </label>
                  <Submit busy={busy}>Confirm usage & deduct stock</Submit>
                </form>
              )}
            </>
          ) : (
            <p className="subtle">
              This cake is not currently open for ingredient usage. Its recorded
              usage remains in history.
            </p>
          )}
        </Modal>
      )}
    </>
  );
}
