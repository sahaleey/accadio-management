export type StockUnit = "g" | "ml" | "piece";
export interface StockItem {
  id: string;
  name: string;
  category: "ingredient" | "packaging";
  unit: StockUnit;
  stock: number;
  minimum: number;
  active: boolean;
  version: number;
}
export interface CakeRecipe {
  id: string;
  name: string;
  flavour: string;
  yieldGrams: number;
  active: boolean;
  version: number;
  items: { itemId: string; quantity: number; name: string; unit: StockUnit }[];
}
export interface StockMovement {
  id: string;
  itemId: string;
  name: string;
  unit: StockUnit;
  kind: string;
  delta: number;
  balance: number;
  used: number;
  wasted: number;
  supplier: string;
  reference: string;
  notes: string;
  actor: string;
  at: string;
  orderId: string | null;
  orderNumber: string | null;
}
export interface IngredientPlan {
  recipeId: string;
  recipeName: string;
  recipeVersion: number;
  weightGrams: number;
  cakeQuantity: number;
  items: {
    itemId: string;
    name: string;
    unit: StockUnit;
    expected: number;
    stock: number;
  }[];
}
export interface IngredientUsage {
  id: string;
  revision: number;
  maker: string;
  at: string;
  notes: string;
  snapshot: IngredientPlan & {
    actual: { itemId: string; used: number; wasted: number }[];
  };
}
export const stockUnits: Record<StockUnit, string> = {
  g: "grams",
  ml: "millilitres",
  piece: "pieces",
};
export function stockDisplay(value: number, unit: StockUnit) {
  return new Intl.NumberFormat("en-IN").format(value) + " " + unit;
}
export function stockQuantity(
  text: string,
  unit: StockUnit,
  displayUnit: string,
): number {
  if (
    !(
      unit === "g" ? ["g", "kg"] : unit === "ml" ? ["ml", "l"] : ["piece"]
    ).includes(displayUnit)
  )
    throw new Error("Choose a unit matching this item.");
  if (!/^\d+(\.\d{1,3})?$/.test(text))
    throw new Error("Enter a quantity with at most three decimal places.");
  const [whole, fraction = ""] = text.split(".");
  const thousand = Number(whole) * 1000 + Number(fraction.padEnd(3, "0"));
  const base =
    displayUnit === "kg" || displayUnit === "l" ? thousand : thousand / 1000;
  if (!Number.isSafeInteger(base) || base < 0 || base > 1000000000)
    throw new Error("Use whole grams, whole millilitres or whole pieces.");
  if (unit === "piece" && displayUnit !== "piece")
    throw new Error("Packaging is counted in whole pieces.");
  return base;
}
