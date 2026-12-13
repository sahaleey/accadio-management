// Real browser coverage against disposable in-memory API data. Never starts the real API.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import sharp from "sharp";

const root = resolve(import.meta.dirname, "../../..");
for (const port of [3001, 4001]) {
  const socket = createServer();
  await new Promise((yes, no) => {
    socket.once("error", () =>
      no(
        new Error(
          `Port ${port} is occupied. Stop the local preview before browser QA.`,
        ),
      ),
    );
    socket.listen(port, "127.0.0.1", yes);
  });
  await new Promise((yes) => socket.close(yes));
}
await mkdir(resolve(root, ".local"), { recursive: true });
const output = await mkdtemp(resolve(root, ".local", "production-ui-"));
let api, web, browser, page;
const logs = [];
const handoverPhoto = {
  name: "handover.png",
  mimeType: "image/png",
  buffer: await sharp({
    create: { width: 160, height: 120, channels: 3, background: "#235b45" },
  })
    .png()
    .toBuffer(),
};
function launch(args, ipc = false) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: ipc ? "development" : "production",
      QA_API_PORT: "4001",
      QA_ORIGIN: "http://localhost:3001",
    },
    stdio: ["ignore", "pipe", "pipe", ...(ipc ? ["ipc"] : [])],
  });
  for (const pipe of [child.stdout, child.stderr])
    pipe.on("data", (chunk) => logs.push(chunk.toString()));
  return child;
}
async function ready(url, child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(logs.join(""));
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out: ${url}\n${logs.join("")}`);
}
try {
  api = launch(["--import", "tsx", "apps/api/test/preview.ts"], true);
  await ready("http://127.0.0.1:4001/api/v1/health", api);
  web = launch([
    "node_modules/next/dist/bin/next",
    "start",
    "apps/web",
    "--hostname",
    "127.0.0.1",
    "--port",
    "3001",
  ]);
  await ready("http://localhost:3001/login", web);
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || "msedge",
    headless: true,
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    permissions: ["geolocation"],
    geolocation: { latitude: 10, longitude: 76, accuracy: 10 },
  });
  page = await context.newPage();
  await page.route("https://tile.openstreetmap.org/**", (route) =>
    route.abort(),
  );
  // Route browser API traffic to the isolated server; no request reaches the
  // normal development database, regardless of the compiled Next rewrite.
  await page.route("**/api/v1/**", async (route) => {
    const response = await route.fetch({
      url: route.request().url().replace("localhost:3001", "localhost:4001"),
    });
    await route.fulfill({ response });
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  async function call(path, method = "GET", data) {
    if (path === "/auth/sign-in" && data?.username === "qa.rider")
      data = {
        ...data,
        location: {
          latitude: 10,
          longitude: 76,
          accuracy: 10,
          observedAt: new Date().toISOString(),
        },
      };
    let headers = {};
    if (method !== "GET") {
      const csrf = await context.request.get(
        "http://localhost:4001/api/v1/auth/csrf",
      );
      headers = {
        "x-csrf-token": (await csrf.json()).csrfToken,
        origin: "http://localhost:3001",
      };
    }
    const res = await context.request.fetch(
      "http://localhost:4001/api/v1" + path,
      { method, headers, data: method === "GET" ? undefined : data || {} },
    );
    assert(res.ok(), `${res.status()} ${await res.text()}`);
    return res.status() === 204 ? undefined : res.json();
  }
  await call("/auth/sign-in", "POST", {
    username: "qa.admin",
    password: "Local preview passphrase 2026!",
  });
  await page.goto("http://localhost:3001/admin/orders/new");
  await expect(
    page.getByText(
      "Select the receiving branch. All cakes are made at ACCADIO Factory.",
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Brand", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Booking branch", { exact: true })).toHaveCount(
    0,
  );
  await expect(
    page.getByLabel("Fulfilment branch", { exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('select option[value="branch"]')).toHaveCount(1);
  await page.screenshot({
    path: resolve(output, "accadio-only-booking.png"),
    fullPage: true,
  });
  // Set up stock and a recipe through real management forms (disposable data only).
  await page.goto("http://localhost:3001/admin/inventory");
  await expect(
    page.getByRole("heading", { name: "Good cakes start here." }),
  ).toBeVisible();
  async function addStock(name, packaging = false) {
    await page
      .getByRole("button", { name: "Add stock item", exact: true })
      .click();
    const m = page.getByRole("dialog");
    await m.getByLabel("Item name", { exact: true }).fill(name);
    if (packaging) {
      await m.getByLabel("Category").selectOption("packaging");
      await m.getByLabel("Stock unit").selectOption("piece");
    }
    await m.getByLabel(/Low-stock minimum/).fill(packaging ? "2" : "500");
    await m
      .getByRole("button", { name: "Save stock item", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const card = page
      .locator(".stock-card")
      .filter({ has: page.getByRole("heading", { name, exact: true }) });
    await card
      .getByRole("button", { name: "Record stock", exact: true })
      .click();
    const receive = page.getByRole("dialog");
    await receive
      .getByLabel("Quantity", { exact: true })
      .fill(packaging ? "10" : "1");
    if (!packaging) await receive.getByLabel("Entry unit").selectOption("kg");
    await receive
      .getByLabel("Supplier", { exact: true })
      .fill("Disposable QA supplier");
    await receive
      .getByLabel("Reason / stock notes", { exact: true })
      .fill("Physical QA purchase received.");
    await receive.getByRole("checkbox").check();
    await receive
      .getByRole("button", { name: "Confirm stock movement", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await addStock("Cake flour");
  await addStock("Cake boxes", true);
  const inventoryCatalog = await call("/inventory"),
    flourId = inventoryCatalog.items.find((i) => i.name === "Cake flour").id,
    boxId = inventoryCatalog.items.find((i) => i.name === "Cake boxes").id;
  await page.setViewportSize({ width: 390, height: 844 });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await expect
    .poll(() =>
      page
        .locator(".sidebar")
        .evaluate((el) => el.getBoundingClientRect().right),
    )
    .toBeLessThanOrEqual(1);
  await page.screenshot({
    path: resolve(output, "mobile-inventory-stock.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Cake recipes", exact: true }).click();
  await page.getByRole("button", { name: "Add recipe", exact: true }).click();
  let recipeModal = page.getByRole("dialog");
  await recipeModal
    .getByLabel("Recipe name", { exact: true })
    .fill("QA sponge recipe");
  await recipeModal
    .getByLabel("Cake flavour", { exact: true })
    .fill("Chocolate");
  await recipeModal.locator(".recipe-row select").nth(0).selectOption(flourId);
  await recipeModal.locator(".recipe-row input").nth(0).fill("400");
  await recipeModal
    .getByRole("button", { name: "Add ingredient row", exact: true })
    .click();
  await recipeModal.locator(".recipe-row select").nth(1).selectOption(boxId);
  await recipeModal.locator(".recipe-row input").nth(1).fill("1");
  await recipeModal
    .getByRole("button", { name: "Save cake recipe", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "QA sponge recipe", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(output, "mobile-cake-recipe.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { scopes } = await call("/orders/options"),
    scope = scopes[0];
  const line = (flavour, inscription) => ({
    id: crypto.randomUUID(),
    flavour,
    weightLabel: "1 kg",
    quantity: 1,
    unitPricePaise: 120000,
    shape: "Round",
    designNotes: "Ivory finish with green detailing",
    inscription,
    accessories: "Candles",
    packaging: "Cake box",
  });
  let order = await call("/orders", "POST", {
    requestId: crypto.randomUUID(),
    draft: {
      type: "delivery",
      brandId: scope.brandId,
      bookingBranchId: scope.branchId,
      fulfilmentBranchId: scopes.find(
        (s) => s.brandId === scope.brandId && s.kind === "factory",
      ).branchId,
      customerName: "Disposable Production QA",
      recipientName: "Private QA recipient",
      recipientPhone: "9876543210",
      deliveryAddress: "Fictional test address",
      dueDate: "2026-12-21",
      dueTime: "14:30",
      productionNotes: "Keep the inscription exactly as booked.",
      lines: [
        line("Chocolate Truffle", "ജന്മദിനാശംസകൾ"),
        line("Vanilla Berry", "Happy Birthday, Asha!"),
      ],
    },
  });
  order = await call(`/orders/${order.id}/submit`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: order.version,
  });
  await page.goto(`http://localhost:3001/admin/orders/${order.id}`);
  await page
    .getByLabel("Design photo", { exact: true })
    .setInputFiles(handoverPhoto);
  await page
    .getByRole("button", { name: "Attach privately", exact: true })
    .click();
  await expect(page.getByAltText("Cake design reference 1")).toBeVisible();
  await call("/auth/sign-out", "POST");
  await page.goto("http://localhost:3001/login");
  await page.getByLabel("Employee username").fill("qa.production");
  await page
    .getByLabel("Password", { exact: true })
    .fill("Local preview passphrase 2026!");
  await page
    .getByRole("button", { name: "Sign in to workspace", exact: true })
    .click();
  await expect(page).toHaveURL("http://localhost:3001/production");
  await page.goto(`http://localhost:3001/production/orders/${order.id}`);
  await page.getByRole("button", { name: "Accept for Production" }).click();
  await expect(page.getByText("0 / 2", { exact: true })).toBeVisible();
  await page.screenshot({
    path: resolve(output, "desktop-workbench.png"),
    fullPage: true,
  });
  for (let i = 0; i < 2; i++) {
    let card = page.locator(".production-line").nth(i);

    await card
      .getByRole("button", { name: "Assign maker", exact: true })
      .click();
    let modal = page.getByRole("dialog");
    await modal
      .getByLabel("Production employee")
      .selectOption({ label: "Preview Maker" });
    await modal.getByRole("button", { name: "Confirm assignment" }).click();
    await expect(
      card.getByText("Preview Maker · You", { exact: true }),
    ).toBeVisible();
    if (i === 0) {
      await card
        .getByRole("button", { name: "Ingredients & stock usage", exact: true })
        .click();
      const usageModal = page.getByRole("dialog");
      await usageModal
        .getByRole("button", {
          name: "Calculate expected ingredients",
          exact: true,
        })
        .click();
      const flourGroup = usageModal.getByRole("group", {
        name: "Cake flour (g)",
        exact: true,
      });
      await flourGroup
        .getByLabel("Actually used (g)", { exact: true })
        .fill("350");
      await flourGroup.getByLabel("Wasted (g)", { exact: true }).fill("25");
      await page.setViewportSize({ width: 390, height: 844 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await expect
        .poll(() =>
          page
            .locator(".sidebar")
            .evaluate((el) => el.getBoundingClientRect().right),
        )
        .toBeLessThanOrEqual(1);
      await page.screenshot({
        path: resolve(output, "mobile-ingredient-usage.png"),
        fullPage: false,
      });
      await usageModal.getByRole("checkbox").check();
      await usageModal
        .getByRole("button", {
          name: "Confirm usage & deduct stock",
          exact: true,
        })
        .click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const afterUsage = await call("/inventory");
      assert.equal(afterUsage.items.find((i) => i.id === flourId).stock, 625);
      assert.equal(afterUsage.items.find((i) => i.id === boxId).stock, 9);
      await page.setViewportSize({ width: 1440, height: 1000 });
    }

    await card
      .getByRole("button", { name: "Record work & quality check" })
      .click();
    modal = page.getByRole("dialog");
    await modal.getByLabel("Batch reference").fill("QA-BATCH-" + i);
    await modal
      .getByLabel("Ingredient / lot usage notes")
      .fill("Flour F12; cream C34; test lot reference.");
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(modal.getByLabel("Ingredient / lot usage notes")).toHaveValue(
      "Flour F12; cream C34; test lot reference.",
    );
    if (i === 0) {
      await modal
        .getByRole("button", { name: "Save preparation notes" })
        .click();
      await expect(card.getByText("QA-BATCH-0", { exact: true })).toBeVisible();
      await page.reload();
      card = page.locator(".production-line").nth(i);
      await expect(card.getByText("QA-BATCH-0", { exact: true })).toBeVisible();
      await card
        .getByRole("button", { name: "Record work & quality check" })
        .click();
      modal = page.getByRole("dialog");
      await expect(modal.getByLabel("Batch reference")).toHaveValue(
        "QA-BATCH-0",
      );
      // Native form validation must prevent a release without all confirmations.
      await modal
        .getByRole("button", { name: "Confirm checks & release line" })
        .click();
      await expect(modal).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({
        path: resolve(output, "mobile-quality-form.png"),
        fullPage: false,
      });
      await expect(
        modal.getByRole("heading", {
          name: "Preparation & maker quality check",
        }),
      ).toBeVisible();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    for (const checkbox of await modal.getByRole("checkbox").all())
      await checkbox.check();
    await modal
      .getByRole("button", { name: "Confirm checks & release line" })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText(`${i + 1} / 2`, { exact: true })).toBeVisible();
    if (i === 0)
      await expect(
        page.getByText("In preparation", { exact: false }).first(),
      ).toBeVisible();
  }
  await expect(
    page.getByText("Production complete.", { exact: true }),
  ).toBeVisible();
  assert.equal(
    await page.getByText("Private QA recipient", { exact: true }).count(),
    0,
  );
  assert.equal(
    await page.getByText("Advances & verification", { exact: true }).count(),
    0,
  );
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: resolve(output, "mobile-released.png"),
    fullPage: true,
  });
  async function signAs(username, role) {
    await call("/auth/sign-out", "POST");
    await call("/auth/sign-in", "POST", {
      username,
      password: "Local preview passphrase 2026!",
    });
    await page.goto(`http://localhost:3001/${role}/orders/${order.id}`);
    await expect(
      page.getByRole("heading", { name: "Packing & independent verification" }),
    ).toBeVisible();
  }
  await signAs("qa.packing", "packing");
  await page.goto("http://localhost:3001/packing/alerts");
  await expect(
    page.getByRole("heading", { name: "Nothing slips past." }),
  ).toBeVisible();
  await expect(
    page.locator(".alert-card").filter({ hasText: "Ready for Packing" }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Readiness sound off", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await page
    .getByRole("button", { name: "Readiness sound off", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Readiness sound on", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("button", { name: "Readiness sound on", exact: true })
    .click();
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: resolve(output, "mobile-alerts-ready.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Acknowledge alert", exact: true })
    .click();
  await expect(page.locator(".alert-card")).toHaveCount(0);
  await page.getByLabel("Show alerts", { exact: true }).selectOption("all");
  await expect(page.locator(".alert-card.acknowledged")).toHaveCount(1);
  await page.reload();
  await page.getByLabel("Show alerts", { exact: true }).selectOption("all");
  await expect(page.locator(".alert-card.acknowledged")).toHaveCount(1);
  await page.goto(`http://localhost:3001/packing/orders/${order.id}`);
  await page
    .getByRole("button", { name: "Record Packing checks", exact: true })
    .click();
  let packingModal = page.getByRole("dialog");
  for (const checkbox of await packingModal.getByRole("checkbox").all())
    await checkbox.check();
  await packingModal
    .getByRole("button", { name: "Confirm Packing checks", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText(
      "Another Packing employee or Admin must independently verify your checks.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Independently verify Packing",
      exact: true,
    }),
  ).toHaveCount(0);
  await signAs("qa.review", "packing");
  await page
    .getByRole("button", { name: "Independently verify Packing", exact: true })
    .click();
  packingModal = page.getByRole("dialog");
  for (const checkbox of await packingModal.getByRole("checkbox").all())
    await checkbox.check();
  await packingModal
    .getByRole("button", {
      name: "Confirm independent verification",
      exact: true,
    })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("Packing independently verified.", { exact: true }),
  ).toBeVisible();
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: resolve(output, "mobile-packing-verified.png"),
    fullPage: true,
  });
  // Documents use a separate clean print surface and never transfer custody.
  for (const kind of ["invoice", "packing"]) {
    await page.goto(
      `http://localhost:3001/packing/orders/${order.id}/documents/${kind}`,
    );
    const sheet = page.locator(".document-sheet");
    await expect(sheet).toBeVisible();
    const text = await sheet.innerText();
    assert.match(
      text,
      kind === "invoice" ? /INV-\d{4}-\d{6}/ : /PK-\d{4}-\d{6}/,
    );
    assert.equal(
      await sheet.getByAltText("Staff handover QR code").count(),
      kind === "packing" ? 1 : 0,
    );
    assert.equal(text.includes("Balance due"), kind === "invoice");
    assert.equal(text.includes("Batch / maker"), kind === "packing");
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({
      path: resolve(output, `document-${kind}-a4.png`),
      fullPage: true,
    });
    await page.pdf({
      path: resolve(output, `document-${kind}-a4.pdf`),
      preferCSSPageSize: true,
      printBackground: true,
    });
    await page.getByLabel("Paper layout").selectOption("thermal");
    await expect(page.locator(".document-thermal")).toBeVisible();
    await page.emulateMedia({ media: "print" });
    assert.equal(await page.locator(".document-controls").isVisible(), false);
    const width = await sheet.evaluate(
      (el) => el.getBoundingClientRect().width,
    );
    assert(
      width > 286 && width < 288,
      `Expected 76 mm print sheet, got ${width}px`,
    );
    assert(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.pdf({
      path: resolve(output, `document-${kind}-thermal.pdf`),
      width: "76mm",
      height: "600mm",
      preferCSSPageSize: true,
    });
    await page.emulateMedia({ media: "screen" });
    await page.evaluate(() => {
      window.print = () => {
        window.__printed = true;
      };
    });
    await page
      .getByRole("button", { name: "Print / Save as PDF", exact: true })
      .click();
    await expect.poll(() => page.evaluate(() => window.__printed)).toBe(true);
    await page.screenshot({
      path: resolve(output, `document-${kind}-thermal.png`),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await call("/auth/sign-out", "POST");
  await page.goto(`http://localhost:3001/handover/${order.id}`);
  await expect(page.getByLabel("Employee username")).toBeVisible();
  await page.getByLabel("Employee username").fill("qa.review");
  await page
    .getByLabel("Password", { exact: true })
    .fill("Local preview passphrase 2026!");
  await page
    .getByRole("button", { name: "Sign in to workspace", exact: true })
    .click();
  await expect(page).toHaveURL(
    `http://localhost:3001/packing/orders/${order.id}`,
  );
  await page
    .getByRole("button", { name: "Place on hold", exact: true })
    .click();
  await page
    .getByLabel("Reason for Packing hold")
    .fill("Recheck the finish before handover.");
  await page.getByRole("button", { name: "Confirm hold", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("On hold: Recheck the finish before handover.", {
      exact: true,
    }),
  ).toBeVisible();
  await signAs("qa.production", "production");
  await page
    .locator(".production-line")
    .first()
    .getByRole("button", { name: "Reopen for correction" })
    .click();
  await page
    .getByLabel("Reason for correction")
    .fill("Recheck the finish before Packing.");
  await page.getByRole("button", { name: "Reopen line", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("1 / 2", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Production complete.", { exact: true }),
  ).toHaveCount(0);
  await page.goto("http://localhost:3001/production/orders");
  await expect(page).toHaveURL("http://localhost:3001/production/orders");
  await page.getByLabel("Assignment", { exact: true }).selectOption("1");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    page.getByRole("link", { name: order.number, exact: true }),
  ).toBeVisible();
  await page.getByLabel("Status", { exact: true }).selectOption("ready");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    page.getByRole("link", { name: order.number, exact: true }),
  ).toHaveCount(0);
  // Finish the reopened line, then exercise real dispatch and Rider UI.
  let latest = await call(`/orders/${order.id}`);
  const pending = latest.production.lines.find((l) => l.state !== "released");
  latest = await call(`/orders/${order.id}/production/release`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: latest.version,
    lineId: pending.lineId,
    batch: "QA-REWORK",
    ingredients: "Cream C34",
    specificationChecked: true,
    inscriptionChecked: true,
    finishChecked: true,
  });
  await signAs("qa.packing", "packing");
  latest = await call(`/orders/${order.id}`);
  const flags = {
    specificationChecked: true,
    inscriptionChecked: true,
    packagingChecked: true,
    batchesChecked: true,
  };
  latest = await call(`/orders/${order.id}/packing/check`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: latest.version,
    ...flags,
  });
  const check = latest.packing.checks.find((c) => !c.invalidatedAt);
  await signAs("qa.review", "packing");
  latest = await call(`/orders/${order.id}`);
  await call(`/orders/${order.id}/packing/verify`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: latest.version,
    checkId: check.id,
    ...flags,
  });
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(
    page.getByText("Packing independently verified.", { exact: true }),
  ).toBeVisible();
  const originalInvoice = await call(`/orders/${order.id}/documents/invoice`);
  await page
    .getByRole("button", { name: "Amend inscription", exact: true })
    .click();
  let amendment = page.getByRole("dialog");
  const revisedInscription =
    "ജന്മദിനാശംസകൾ <script>window.__unsafe=true</script>";
  await amendment
    .getByLabel("Exact revised inscription")
    .fill(revisedInscription);
  await amendment
    .getByLabel("Reason for inscription change")
    .fill("Customer corrected the spelling before dispatch.");
  await amendment.getByRole("checkbox").check();
  await amendment
    .getByRole("button", { name: "Save inscription revision", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("Revision 2 needs Production acknowledgement.", {
      exact: true,
    }),
  ).toBeVisible();
  await page.goto(
    `http://localhost:3001/packing/orders/${order.id}/documents/invoice`,
  );
  await expect(
    page.getByRole("heading", { name: "Document unavailable", exact: true }),
  ).toBeVisible();
  await signAs("qa.production", "production");
  await page.goto("http://localhost:3001/production/alerts");
  await expect(
    page.locator(".alert-card").filter({
      hasText: "Revised inscription requires Production acknowledgement",
    }),
  ).toHaveCount(1);
  await page
    .locator(".alert-card")
    .filter({
      hasText: "Revised inscription requires Production acknowledgement",
    })
    .getByRole("link", { name: "Open order", exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: "Record work & quality check",
      exact: true,
    }),
  ).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.__unsafe), undefined);
  await expect(
    page
      .locator(".amendment-history")
      .getByText(revisedInscription, { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: resolve(output, "mobile-inscription-review.png"),
    fullPage: true,
  });
  await page.locator(".amendment-pending").getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Acknowledge current revision", exact: true })
    .click();
  await expect(page.locator(".amendment-pending")).toHaveCount(0);
  latest = await call(`/orders/${order.id}`);
  latest = await call(`/orders/${order.id}/production/release`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: latest.version,
    lineId: latest.lines[0].id,
    batch: "AMENDED-UI",
    ingredients: "Existing ingredients, corrected inscription",
    specificationChecked: true,
    inscriptionChecked: true,
    finishChecked: true,
  });
  await signAs("qa.packing", "packing");
  latest = await call(`/orders/${order.id}`);
  latest = await call(`/orders/${order.id}/packing/check`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: latest.version,
    ...flags,
  });
  await signAs("qa.review", "packing");
  latest = await call(`/orders/${order.id}`);
  await call(`/orders/${order.id}/packing/verify`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: latest.version,
    checkId: latest.packing.checks.find((c) => !c.invalidatedAt).id,
    ...flags,
  });
  assert.equal(
    (await call(`/orders/${order.id}/documents/invoice`)).number,
    originalInvoice.number,
  );
  await page.reload();
  await page.getByRole("button", { name: "Assign rider", exact: true }).click();
  await page
    .getByLabel("Rider", { exact: true })
    .selectOption({ label: "Preview Rider" });
  await page
    .getByLabel("Vehicle / transport identification")
    .fill("QA delivery vehicle");
  let dispatchModal = page.getByRole("dialog");
  for (const c of await dispatchModal.getByRole("checkbox").all())
    await c.check();
  await dispatchModal
    .getByRole("button", { name: "Confirm rider assignment" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("Awaiting rider confirmation", { exact: true }),
  ).toBeVisible();
  await call("/auth/sign-out", "POST");
  await call("/auth/sign-in", "POST", {
    username: "qa.rider",
    password: "Local preview passphrase 2026!",
  });
  await page.goto("http://localhost:3001/rider");
  await page
    .getByRole("button", { name: "Start on-duty shift", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "End shift", exact: true }),
  ).toBeVisible();
  await page.goto("http://localhost:3001/rider/deliveries");
  await page.getByRole("link", { name: order.number, exact: true }).click();
  await page
    .getByRole("button", { name: "Accept physical custody", exact: true })
    .click();
  await page
    .getByLabel("Employee handing over the cakes")
    .fill("Preview Packer");
  const custodyModal = page.getByRole("dialog");
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(
    custodyModal.getByLabel("Employee handing over the cakes"),
  ).toHaveValue("Preview Packer");
  for (const c of await custodyModal.getByRole("checkbox").all())
    await c.check();
  await custodyModal
    .getByRole("button", { name: "Confirm physical receipt" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("Physical custody accepted.", { exact: true }),
  ).toBeVisible();
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: resolve(output, "mobile-rider-custody.png"),
    fullPage: true,
  });
  for (const label of [
    "Start delivery trip",
    "Confirm arrival",
    "Confirm recipient handover",
  ]) {
    await page.getByRole("button", { name: label, exact: true }).click();
    const m = page.getByRole("dialog");
    if (label === "Confirm recipient handover") {
      await m
        .getByLabel("Handover photo", { exact: true })
        .setInputFiles(handoverPhoto);
      await m
        .getByRole("button", { name: "Upload handover photo", exact: true })
        .click();
      await expect(m.getByAltText("Selected handover photo")).toBeVisible();
      await m
        .getByRole("button", { name: "Send recipient handover code" })
        .click();
      await expect(
        m.getByText(
          "Test SMS placed in the Admin local inbox. No real SMS was sent.",
          { exact: true },
        ),
      ).toBeVisible();
      const recipientContext = await browser.newContext();
      async function recipientCall(path, method = "GET", data) {
        let headers = {};
        if (method !== "GET") {
          const csrf = await recipientContext.request.get(
            "http://localhost:4001/api/v1/auth/csrf",
          );
          headers = {
            origin: "http://localhost:3001",
            "x-csrf-token": (await csrf.json()).csrfToken,
          };
        }
        const r = await recipientContext.request.fetch(
          "http://localhost:4001/api/v1" + path,
          { method, headers, data },
        );
        assert(r.ok());
        return r.json();
      }
      await recipientCall("/auth/sign-in", "POST", {
        username: "qa.admin",
        password: "Local preview passphrase 2026!",
      });
      const inbox = await recipientCall("/admin/test-sms");
      const code = inbox.messages
        .find((msg) => msg.order_id === order.id)
        .body.match(/code (\d{6})/)[1];
      await m.getByLabel("Recipient SMS code").fill(code);
      const adminMap = await recipientContext.newPage();
      await adminMap.route("https://tile.openstreetmap.org/**", (route) =>
        route.abort(),
      );
      await adminMap.route("**/api/v1/**", async (route) => {
        const response = await route.fetch({
          url: route
            .request()
            .url()
            .replace("localhost:3001", "localhost:4001"),
        });
        await route.fulfill({ response });
      });
      await adminMap.goto("http://localhost:3001/admin/fleet");
      await expect(adminMap.locator(".fleet-vehicle svg")).toBeVisible();
      await expect(
        adminMap.getByText("Preview Rider", { exact: true }),
      ).toBeVisible();
      await adminMap.screenshot({
        path: resolve(output, "admin-fleet-map.png"),
        fullPage: true,
      });
      await adminMap.setViewportSize({ width: 390, height: 844 });
      assert(
        await adminMap.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await recipientContext.close();
    }

    if (label === "Confirm recipient handover")
      await m
        .getByLabel("Person who received the cakes")
        .fill("QA Actual Receiver");
    await m.getByRole("checkbox").check();
    await m.getByRole("button", { name: label, exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await expect(
    page.getByText("Recipient handover recorded", { exact: true }),
  ).toBeVisible();
  await expect(page.getByAltText("Recorded handover photo")).toBeVisible();
  const navigation = page.getByRole("link", {
    name: "Open directions · Apple Maps",
    exact: true,
  });
  const destination = new URL(await navigation.getAttribute("href"));
  assert.equal(destination.hostname, "maps.apple.com");
  assert.equal(
    destination.searchParams.get("destination"),
    "Fictional test address",
  );
  await expect(page.getByAltText("Recorded handover photo")).toHaveJSProperty(
    "naturalWidth",
    160,
  );
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.locator(".journey-shell").evaluate((el) =>
    Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished),
    ),
  );
  await page.screenshot({
    path: resolve(output, "mobile-delivered.png"),
    fullPage: true,
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await page
      .locator(".journey-glow")
      .evaluate((e) => getComputedStyle(e).animationName),
    "none",
  );

  // Customer collection, branch cash handover and payment verification stay independent.
  await page
    .getByRole("button", { name: "Record customer collection", exact: true })
    .click();
  let cashModal = page.getByRole("dialog");
  await cashModal
    .getByLabel("Payment method", { exact: true })
    .selectOption("card");
  await expect(
    cashModal.getByLabel("Transaction reference", { exact: true }),
  ).toBeVisible();
  await cashModal
    .getByLabel("Payment method", { exact: true })
    .selectOption("prepaid");
  await expect(
    cashModal.getByLabel("Transaction reference", { exact: true }),
  ).toBeVisible();
  await cashModal
    .getByLabel("Payment method", { exact: true })
    .selectOption("cash");
  await cashModal
    .getByLabel("Amount collected (₹)", { exact: true })
    .fill("1000");
  await cashModal.getByRole("checkbox").check();
  await cashModal
    .getByRole("button", { name: "Save collection report", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto("http://localhost:3001/rider/collections");
  await expect(
    page.getByRole("heading", { name: "Every collection, accounted for." }),
  ).toBeVisible();
  await expect(page.locator(".collection-card")).toHaveCount(1);
  const collectionReport = (await call("/collections")).collections[0];
  assert.equal(collectionReport.amountPaise, 100000);
  assert.equal(collectionReport.paymentStatus, "pending");
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: resolve(output, "mobile-rider-collections.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Report cash handover", exact: true })
    .click();
  cashModal = page.getByRole("dialog");
  await cashModal
    .getByLabel("Cash being handed over (₹)", { exact: true })
    .fill("800");
  await cashModal
    .getByLabel("Handover notes (optional)", { exact: true })
    .fill("Cash brought to the branch desk for counting.");
  await cashModal.getByRole("checkbox").check();
  await cashModal
    .getByRole("button", { name: "Submit handover report", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".cash-handover-entry.pending")).toHaveCount(1);
  const proposedLedger = await call("/collections");
  assert.equal(proposedLedger.totals.cashPendingHandover, 80000);
  assert.equal(proposedLedger.totals.cashOutstanding, 100000);
  assert.equal(proposedLedger.totals.cashReceived, 0);
  await page.screenshot({
    path: resolve(output, "mobile-rider-pending-handover.png"),
    fullPage: true,
  });
  await signAs("qa.admin", "admin");
  await page.goto("http://localhost:3001/admin/collections");
  await page
    .getByRole("button", { name: "Review handover", exact: true })
    .click();
  cashModal = page.getByRole("dialog");
  await cashModal
    .getByLabel("Cash physically received (₹)", { exact: true })
    .fill("600");
  await cashModal
    .getByLabel("Reason / receipt notes", { exact: true })
    .fill("Partial handover: ₹400 remains to be handed over.");
  await cashModal.getByRole("checkbox").check();
  await cashModal
    .getByRole("button", { name: "Confirm actual cash received", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".collection-card .balance-strip")).toContainText(
    "₹400.00",
  );
  let ledger = await call("/collections");
  assert.equal(ledger.totals.cashOutstanding, 40000);
  assert.equal(ledger.totals.cashPendingHandover, 0);
  assert.equal(ledger.collections[0].handovers[0].receivedPaise, 60000);
  assert.equal(ledger.collections[0].paymentStatus, "pending");
  await page.screenshot({
    path: resolve(output, "mobile-branch-cash-shortage.png"),
    fullPage: true,
  });
  await call("/auth/sign-out", "POST");
  await call("/auth/sign-in", "POST", {
    username: "qa.owner",
    password: "Local preview passphrase 2026!",
  });
  await page.goto("http://localhost:3001/owner/collections");
  await page.getByRole("button", { name: "Receive cash", exact: true }).click();
  cashModal = page.getByRole("dialog");
  await cashModal.getByRole("checkbox").check();
  await cashModal
    .getByRole("button", { name: "Confirm cash received", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  ledger = await call("/collections");
  assert.equal(ledger.totals.cashOutstanding, 0);
  assert.equal(ledger.collections[0].paymentStatus, "pending");
  let paymentOrder = await call(`/orders/${order.id}`);
  paymentOrder = await call(
    `/orders/${order.id}/receipts/${collectionReport.receiptId}/review`,
    "POST",
    {
      requestId: crypto.randomUUID(),
      expectedVersion: paymentOrder.version,
      decision: "verified",
    },
  );
  assert.equal(paymentOrder.money.verified, 100000);
  assert.equal(paymentOrder.status, "delivered");
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: resolve(output, "mobile-owner-cash-settled.png"),
    fullPage: true,
  });
  // A separate disposable order exercises failed custody and physical inspection.
  await signAs("qa.admin", "admin");
  const source = await call(`/orders/${order.id}`);
  let ret = await call("/orders", "POST", {
    requestId: crypto.randomUUID(),
    draft: {
      ...source.booking,
      customerName: "Return UI QA",
      customerPhone: "9876543009",
      lines: [{ ...source.booking.lines[0], id: crypto.randomUUID() }],
    },
  });
  order = ret;
  ret = await call(`/orders/${ret.id}/submit`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: ret.version,
  });
  ret = await call(`/orders/${ret.id}/production/accept`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: ret.version,
  });
  const maker = (await call(`/orders/${ret.id}/production/makers`)).makers[0];
  ret = await call(`/orders/${ret.id}/production/assign`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: ret.version,
    lineId: ret.lines[0].id,
    makerId: maker.id,
  });
  await signAs("qa.production", "production");
  ret = await call(`/orders/${ret.id}/production/release`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: ret.version,
    lineId: ret.lines[0].id,
    batch: "RETURN-UI",
    ingredients: "Test flour lot F2",
    specificationChecked: true,
    inscriptionChecked: true,
    finishChecked: true,
  });
  await signAs("qa.packing", "packing");
  ret = await call(`/orders/${ret.id}/packing/check`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: ret.version,
    ...flags,
  });
  await signAs("qa.review", "packing");
  ret = await call(`/orders/${ret.id}/packing/verify`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: ret.version,
    checkId: ret.packing.checks.find((c) => !c.invalidatedAt).id,
    ...flags,
  });
  const returnRider = (await call(`/orders/${ret.id}/dispatch/riders`))
    .riders[0];
  ret = await call(`/orders/${ret.id}/dispatch/assign`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: ret.version,
    riderId: returnRider.id,
    vehicle: "QA return vehicle",
    recipientChecked: true,
    transportChecked: true,
  });
  await call("/auth/sign-out", "POST");
  await call("/auth/sign-in", "POST", {
    username: "qa.rider",
    password: "Local preview passphrase 2026!",
  });
  await call("/rider/shift/start", "POST", {
    latitude: 10,
    longitude: 76,
    accuracy: 10,
    observedAt: new Date().toISOString(),
  });
  let returnJob = await call(`/deliveries/${ret.id}`);
  await call(`/deliveries/${ret.id}/custody`, "POST", {
    requestId: crypto.randomUUID(),
    expectedVersion: returnJob.version,
    assignmentId: returnJob.assignment.id,
    receivedFrom: "Preview Packer",
    cakesChecked: true,
    transportChecked: true,
    received: true,
  });
  await page.goto(`http://localhost:3001/rider/deliveries/${ret.id}`);
  await page.getByRole("button", { name: "End shift", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Start on-duty shift", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Report delivery problem", exact: true })
    .click();
  await page
    .getByLabel("Problem category")
    .selectOption("customer_unavailable");
  await page
    .getByLabel("What happened?")
    .fill("Customer unavailable; returning the cake safely.");
  await page
    .getByRole("button", { name: "Confirm delivery problem", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Request return inspection", exact: true })
    .click();
  await page
    .getByLabel("Reason for returning")
    .fill("Customer could not receive the cakes.");
  await page
    .getByRole("button", { name: "Confirm return request", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.screenshot({
    path: resolve(output, "mobile-return-request.png"),
    fullPage: true,
  });
  await signAs("qa.review", "packing");
  await page
    .getByRole("button", { name: "Inspect returned goods", exact: true })
    .click();
  await page.getByLabel("Observed return condition").selectOption("damaged");
  await page
    .getByLabel("Inspection notes / missing goods")
    .fill("Box returned; icing damaged. Keep isolated for review.");
  await page.getByRole("dialog").getByRole("checkbox").check();
  await page
    .getByRole("button", { name: "Confirm return inspection", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByText("Inspected by Preview Verifier:", { exact: true }).first(),
  ).toBeVisible();
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: resolve(output, "mobile-return-inspection.png"),
    fullPage: true,
  });

  // Counter pickup and receiving-branch handover use their own staff forms.
  for (const kind of ["pickup", "branch"]) {
    await signAs("qa.admin", "admin");
    let h = await call("/orders", "POST", {
      requestId: crypto.randomUUID(),
      draft: {
        ...source.booking,
        type: kind,
        customerName: "Handover UI " + kind,
        customerPhone: kind === "pickup" ? "9876543041" : "9876543042",
        lines: [{ ...source.booking.lines[0], id: crypto.randomUUID() }],
      },
    });
    order = h;
    h = await call(`/orders/${h.id}/submit`, "POST", {
      requestId: crypto.randomUUID(),
      expectedVersion: h.version,
    });
    h = await call(`/orders/${h.id}/production/accept`, "POST", {
      requestId: crypto.randomUUID(),
      expectedVersion: h.version,
    });
    const handoverMaker = (await call(`/orders/${h.id}/production/makers`))
      .makers[0];
    h = await call(`/orders/${h.id}/production/assign`, "POST", {
      requestId: crypto.randomUUID(),
      expectedVersion: h.version,
      lineId: h.lines[0].id,
      makerId: handoverMaker.id,
    });
    await signAs("qa.production", "production");
    h = await call(`/orders/${h.id}/production/release`, "POST", {
      requestId: crypto.randomUUID(),
      expectedVersion: h.version,
      lineId: h.lines[0].id,
      batch: "HANDOVER-UI",
      ingredients: "Flour F4",
      specificationChecked: true,
      inscriptionChecked: true,
      finishChecked: true,
    });
    await signAs("qa.packing", "packing");
    h = await call(`/orders/${h.id}/packing/check`, "POST", {
      requestId: crypto.randomUUID(),
      expectedVersion: h.version,
      ...flags,
    });
    await signAs("qa.review", "packing");
    h = await call(`/orders/${h.id}/packing/verify`, "POST", {
      requestId: crypto.randomUUID(),
      expectedVersion: h.version,
      checkId: h.packing.checks.find((c) => !c.invalidatedAt).id,
      ...flags,
    });
    await page.reload();
    await page
      .getByRole("button", {
        name:
          kind === "branch"
            ? "Record branch handover"
            : "Record counter pickup",
        exact: true,
      })
      .click();
    const handoverModal = page.getByRole("dialog");
    if (kind === "pickup") {
      await handoverModal
        .getByLabel("Handover photo", { exact: true })
        .setInputFiles(handoverPhoto);
      await handoverModal
        .getByRole("button", { name: "Upload handover photo", exact: true })
        .click();
      await expect(
        handoverModal.getByAltText("Selected handover photo"),
      ).toBeVisible();
    }
    await handoverModal
      .getByLabel("Receiver name", { exact: true })
      .fill("UI " + kind + " receiver");
    await handoverModal
      .getByLabel("Receiver capacity", { exact: true })
      .selectOption(kind === "branch" ? "branch_staff" : "authorized_person");
    await handoverModal
      .getByLabel("Handover notes (optional)")
      .fill("Complete cake order received.");
    for (const check of await handoverModal.getByRole("checkbox").all())
      await check.check();
    await handoverModal
      .getByRole("button", { name: "Confirm physical handover", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    if (kind === "pickup")
      await expect(page.getByAltText("Recorded handover photo")).toBeVisible();
    await page
      .getByRole("button", { name: "Complete fulfilment", exact: true })
      .click();
    const completeModal = page.getByRole("dialog");
    await completeModal.getByRole("checkbox").check();
    await completeModal
      .getByRole("button", {
        name: "Confirm fulfilment completion",
        exact: true,
      })
      .click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByText("FULFILMENT CLOSED", { exact: true }),
    ).toBeVisible();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({
      path: resolve(output, `mobile-${kind}-completed.png`),
      fullPage: true,
    });
    const closed = await call(`/orders/${h.id}`);
    assert.equal(closed.status, "completed");
    assert.equal(closed.money.due, closed.money.total);
    assert.equal(closed.receipts.length, 0);
  }
  await signAs("qa.owner", "owner");
  await page.goto("http://localhost:3001/owner/inventory");
  await page
    .getByRole("button", { name: "Stock history", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "Every movement leaves a record.",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page
      .locator(".stock-history")
      .filter({ hasText: "Cake flour · production" }),
  ).toHaveCount(1);
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: resolve(output, "mobile-inventory-ledger.png"),
    fullPage: true,
  });
  await page.goto("http://localhost:3001/owner/team");
  await expect(
    page.getByRole("heading", { name: "Your branch & factory teams." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add employee", exact: true }).click();
  let teamModal = page.getByRole("dialog");
  await expect(
    teamModal.getByText("Brand & branch access", { exact: true }),
  ).toHaveCount(0);
  await expect(
    teamModal.getByRole("combobox").locator('option[value="owner"]'),
  ).toHaveCount(1);
  await expect(
    teamModal.getByRole("combobox").locator('option[value="admin"]'),
  ).toHaveCount(1);
  await teamModal
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  await page.screenshot({
    path: resolve(output, "mobile-owner-team.png"),
    fullPage: true,
  });
  await call("/auth/sign-out", "POST");
  await call("/auth/sign-in", "POST", {
    username: "qa.admin",
    password: "Local preview passphrase 2026!",
  });
  await page.goto("http://localhost:3001/admin/team");
  await expect(
    page.getByRole("heading", { name: "Your branch & factory teams." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add employee", exact: true }).click();
  teamModal = page.getByRole("dialog");
  await expect(
    teamModal
      .getByRole("combobox")
      .locator('option[value="owner"],option[value="admin"]'),
  ).toHaveCount(0);
  await teamModal
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({
    path: resolve(output, "mobile-branch-admin-team.png"),
    fullPage: true,
  });
  // Each role lands on a real dashboard. Financial summaries stay with management.
  for (const [role, heading, cards] of [
    ["owner", "Your business at a glance.", 8],
    ["admin", "Your operations, together.", 8],
    ["production", "Kitchen workbench.", 6],
    ["packing", "The Packing desk.", 6],
    ["rider", "My route today.", 4],
  ]) {
    await call("/auth/sign-out", "POST");
    await call("/auth/sign-in", "POST", {
      username: "qa." + role,
      password: "Local preview passphrase 2026!",
    });
    await page.goto("http://localhost:3001/" + role);
    await expect(
      page.getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
    await expect(page.locator(".dashboard-metric")).toHaveCount(cards);
    await expect(
      page.locator(".sidebar .nav-link[aria-current='page']"),
    ).toHaveText("Dashboard");
    await expect(page.locator(".dashboard-chart")).toHaveCount(
      ["owner", "admin"].includes(role) ? 1 : 0,
    );
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        role + " dashboard overflow at " + width,
      );
      await page.screenshot({
        path: resolve(output, `dashboard-${role}-${width}.png`),
        fullPage: true,
      });
    }
    await page.getByLabel("Dashboard period").selectOption("7d");
    await expect(page.locator(".dashboard-updated")).toBeVisible();
    await expect(page.locator(".dashboard-metric")).toHaveCount(cards);
    await page.getByLabel("Dashboard period").selectOption("30d");
    await expect(page.locator(".dashboard-metric")).toHaveCount(cards);
    await page
      .getByRole("button", { name: "Refresh dashboard", exact: true })
      .click();
    await expect(page.locator(".dashboard-updated")).toBeVisible();
  }
  for (const role of ["owner", "admin", "production", "packing", "rider"]) {
    await call("/auth/sign-out", "POST");
    await call("/auth/sign-in", "POST", {
      username: "qa." + role,
      password: "Local preview passphrase 2026!",
    });
    await page.goto(`http://localhost:3001/${role}/reports`);
    await expect(
      page.getByRole("heading", {
        name: "The details behind the day.",
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByLabel("Report scheduled from", { exact: true })
      .fill("2026-12-01");
    await page
      .getByLabel("Report scheduled through", { exact: true })
      .fill("2026-12-31");
    await page
      .getByRole("button", { name: "Apply report filters", exact: true })
      .click();
    await expect(page.locator(".report-record").first()).toBeVisible();
    if (!["owner", "admin"].includes(role))
      await expect(
        page.getByText("Booked order value", { exact: true }),
      ).toHaveCount(0);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        role + " reports overflow at " + width,
      );
      await page.screenshot({
        path: resolve(output, `reports-${role}-${width}.png`),
        fullPage: true,
      });
    }
    if (["owner", "admin"].includes(role)) {
      await page.goto(`http://localhost:3001/${role}/receivables`);
      await expect(
        page.getByRole("heading", {
          name: "Every balance, in view.",
          exact: true,
        }),
      ).toBeVisible();
      await page
        .getByLabel("Search report records", { exact: true })
        .fill(source.number);
      await page
        .getByRole("button", { name: "Apply report filters", exact: true })
        .click();
      await expect(page.locator(".report-record")).toHaveCount(1);
      await expect(page.locator(".report-record-values strong")).toContainText(
        "₹1,400.00",
      );
      await page.screenshot({
        path: resolve(output, `receivables-${role}-mobile.png`),
        fullPage: true,
      });
    }
    if (role === "production") {
      await page.goto("http://localhost:3001/production/orders");
      await page
        .getByRole("button", { name: "Branch production sheet", exact: true })
        .click();
      await expect(
        page.getByLabel("Order type filter", { exact: true }),
      ).toHaveValue("branch");
      await page.getByLabel("Cake weight filter", { exact: true }).fill("1 kg");
      await page
        .getByLabel("Due by time filter", { exact: true })
        .fill("23:59");
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      await page.screenshot({
        path: resolve(output, "production-branch-sheet-mobile.png"),
        fullPage: true,
      });
    }
  }
  for (const code of ["accadio", "caramello", "lavanya"]) {
    await call("/auth/sign-out", "POST");
    await call("/auth/sign-in", "POST", {
      username: "qa." + code,
      password: "Local preview passphrase 2026!",
    });
    const current = await call("/auth/session");
    assert.equal(current.factoryAccess, false);
    assert.equal(current.scopes.filter((s) => s.kind === "branch").length, 1);
    await page.goto("http://localhost:3001/admin/orders/new");
    await expect(page.getByLabel("Receiving branch")).toBeVisible();
    await expect(
      page.getByLabel("Receiving branch").locator("option"),
    ).toHaveCount(1);
    assert.equal(
      await page.getByLabel("Receiving branch").inputValue(),
      current.workplaceId,
    );
    await expect(
      page
        .locator(".sidebar")
        .getByText("Ingredients & recipes", { exact: true }),
    ).toHaveCount(0);
    await call("/admin/users", "POST", {
      username: "qa." + code + ".clerk",
      displayName: code + " clerk",
      role: "packing",
    });
    await page.goto("http://localhost:3001/admin/team");
    await expect(
      page.getByText(code + " clerk", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Preview Maker", { exact: true })).toHaveCount(
      0,
    );
    await page
      .getByRole("button", { name: "Add employee", exact: true })
      .click();
    const branchModal = page.getByRole("dialog");
    await expect(
      branchModal.getByLabel("Branch or factory").locator("option"),
    ).toHaveCount(1);
    await branchModal
      .getByRole("button", { name: "Close dialog", exact: true })
      .click();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({
      path: resolve(output, "branch-" + code + "-team.png"),
      fullPage: true,
    });
  }
  assert.deepEqual(errors, [], "Browser console errors");
  console.log(`Production browser flow passed. Screenshots: ${output}`);
} catch (error) {
  if (page) {
    await page
      .screenshot({ path: resolve(output, "failure.png"), fullPage: true })
      .catch(() => {});
    console.error(
      await page
        .locator("body")
        .innerText()
        .catch(() => ""),
    );
  }
  console.error(logs.join(""));
  throw error;
} finally {
  await browser?.close();
  if (web && web.exitCode === null) {
    const end = once(web, "exit");
    web.kill();
    await end;
  }
  if (api && api.exitCode === null) {
    const end = once(api, "exit");
    api.send("shutdown");
    await end;
  }
}
