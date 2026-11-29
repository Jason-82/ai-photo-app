import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import pg from "pg";

/**
 * Opt-in screenshots of the main screens (SCREENSHOTS=1), for docs and
 * design review. Not part of the regular test run.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const out = (name: string) => path.join(here, "..", "..", "..", "docs", "screenshots", `${name}.jpg`);
const db = new pg.Pool({ connectionString: process.env.E2E_DATABASE_URL ?? "postgres://app:app@localhost:5432/app_e2e" });

test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture screenshots");
test.afterAll(async () => db.end());

test("capture main screens", async ({ page }) => {
  await page.goto("/");
  await page.screenshot({ path: out("01-landing"), fullPage: true, type: "jpeg", quality: 80 });
  const email = `shots-${Date.now()}@example.com`;
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText("for a sign-in link")).toBeVisible();
  let link = "";
  for (let i = 0; i < 40 && !link; i++) {
    const { rows } = await db.query('select text from dev_mailbox where "to" = $1 limit 1', [email]);
    link = rows[0]?.text.match(/https?:\/\/\S+/)?.[0] ?? "";
    if (!link) await page.waitForTimeout(250);
  }
  await page.goto(link);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/consent/);
  await page.screenshot({ path: out("02-consent"), fullPage: true, type: "jpeg", quality: 80 });
  await page.getByRole("checkbox").first().check();
  await page.getByRole("checkbox").nth(1).check();
  await page.getByRole("button", { name: "I agree" }).click();
  await page.getByRole("button", { name: "Take selfie" }).click();
  await expect(page).toHaveURL(/welcome/);
  await page.getByRole("link", { name: "Make my first photo" }).click();
  await page.getByTestId("photo-input").setInputFiles(path.join(here, "fixtures", "me.jpg"));
  await expect(page.getByText("matched your selfie")).toBeVisible();
  await expect(page.locator('img[src*="reference.jpg"]').first()).toHaveJSProperty("complete", true);
  await page.waitForTimeout(300);
  await page.screenshot({ path: out("03-create-photos"), fullPage: true, type: "jpeg", quality: 80 });
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: /Santorini terrace/ }).click();
  await page.screenshot({ path: out("04-create-scene"), fullPage: true, type: "jpeg", quality: 80 });
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("switch").check();
  await page.getByRole("button", { name: "More" }).click();
  await page.screenshot({ path: out("05-create-companions"), fullPage: true, type: "jpeg", quality: 80 });
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.screenshot({ path: out("06-create-options"), fullPage: true, type: "jpeg", quality: 80 });
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.locator("section").getByRole("button", { name: "Generate" }).click();
  await expect(page.getByRole("heading", { name: "Your photos", exact: true })).toBeVisible({ timeout: 90_000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: out("07-results"), fullPage: true, type: "jpeg", quality: 80 });
  await db.query("update users set role = 'admin' where email = $1", [email]);
  await page.goto("/admin");
  await page.screenshot({ path: out("08-admin-metrics"), fullPage: true, type: "jpeg", quality: 80 });
  await page.goto("/takedown");
  await page.screenshot({ path: out("09-takedown"), fullPage: true, type: "jpeg", quality: 80 });
});
