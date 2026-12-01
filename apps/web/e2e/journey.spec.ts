import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => path.join(here, "fixtures", name);
const db = new pg.Pool({ connectionString: process.env.E2E_DATABASE_URL ?? "postgres://app:app@localhost:5432/app_e2e" });

test.afterAll(async () => {
  await db.end();
});

async function magicLink(email: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const { rows } = await db.query('select text from dev_mailbox where "to" = $1 order by created_at desc limit 1', [email]);
    const m = rows[0]?.text.match(/https?:\/\/\S+/);
    if (m) return m[0];
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No magic link for ${email}`);
}

async function signUp(page: Page, email: string) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText("for a sign-in link")).toBeVisible();
  await page.goto(await magicLink(email));
  await expect(page).toHaveURL(/\/onboarding\/age/);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/onboarding\/consent/);
  await page.getByRole("checkbox").first().check();
  await page.getByRole("checkbox").nth(1).check();
  await page.getByRole("button", { name: "I agree" }).click();
  await expect(page).toHaveURL(/\/onboarding\/verify/);
  // Chromium's fake camera stands in for the selfie (mock liveness in development).
  const snap = page.getByRole("button", { name: "Take selfie" });
  await expect(snap).toBeEnabled();
  await snap.click();
  await expect(page).toHaveURL(/\/onboarding\/welcome/, { timeout: 60_000 });
  await expect(page.getByText("You're verified. You have 2 free creations.")).toBeVisible();
}

test("signup, create, refine, download, takedown, admin removal and account deletion", async ({ page, browser }) => {
  const email = `e2e-${Date.now()}@example.com`;
  const started = Date.now();
  await signUp(page, email);
  expect(Date.now() - started).toBeLessThan(5 * 60_000);

  // Upload: a photo of someone else is rejected, a photo of the user is accepted.
  await page.getByRole("link", { name: "Make my first photo" }).click();
  await expect(page).toHaveURL(/\/create/);
  await page.getByTestId("photo-input").setInputFiles(fixture("someone-else.jpg"));
  await expect(page.getByText("doesn't match your verified selfie")).toBeVisible();
  await page.getByTestId("photo-input").setInputFiles(fixture("me.jpg"));
  await expect(page.getByText("matched your selfie")).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();

  // Scene, companions, options.
  await page.getByRole("button", { name: /Tropical beach/ }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("switch").check();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: /Reimagine/ }).click();
  await page.getByRole("button", { name: "Beach casual" }).click();
  // Photo options: a style (film grain comes on with it), framing and expression.
  await page.getByRole("button", { name: "Black & white" }).click();
  await expect(page.getByRole("switch", { name: "Film grain" })).toBeChecked();
  await page.getByRole("button", { name: "Full body" }).click();
  await page.getByRole("button", { name: "Big smile" }).click();
  await page.getByRole("button", { name: /^4:5$/ }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Black & white · film grain")).toBeVisible();
  await expect(page.getByText("Full body · Big smile")).toBeVisible();
  await expect(page.getByText("Uses 1 credit · you have 2")).toBeVisible();
  await page.locator("section").getByRole("button", { name: "Generate" }).click();

  // Results: four labeled photos.
  await expect(page).toHaveURL(/\/requests\//);
  await expect(page.getByRole("heading", { name: "Your photos", exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole("button", { name: /^Option \d$/ })).toHaveCount(4);
  const requestId = page.url().split("/requests/")[1]!;

  // Admins see each photo's face score under it, and every picture in the face check panel.
  await expect(page.getByText(/Admins only:/)).toHaveCount(0);
  await db.query("update users set role = 'admin' where email = $1", [email]);
  await page.reload();
  await expect(page.getByText(/Admins only:/)).toBeVisible();
  await expect(page.getByRole("heading", { name: /Face check · admins only/ })).toBeAttached();
  // Admins comparing models (COMPARE_MODELS) are told which ones on the Generate step, before anything is made.
  await page.goto("/create");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: /Tropical beach/ }).click();
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText(/Admins only: your pictures use .+ \(set by COMPARE_MODELS\)/)).toBeVisible();
  await page.goto(`/requests/${requestId}`);
  await db.query("update users set role = 'user' where email = $1", [email]);
  await page.reload();
  await expect(page.getByRole("button", { name: /^Option \d$/ })).toHaveCount(4);

  // Download: full resolution with Content Credentials embedded.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download", exact: true }).click(),
  ]);
  const file = await readFile((await download.path())!);
  expect(file.subarray(0, 2).toString("hex")).toBe("ffd8");
  expect(file.includes(Buffer.from("c2pa"))).toBe(true);
  expect(file.includes(Buffer.from("trainedAlgorithmicMedia"))).toBe(true);

  // Feedback for Gate B, then a refinement.
  await page.getByRole("button", { name: "Doesn't look like me" }).click();
  await expect(page.getByText("We use this to improve likeness")).toBeVisible();
  await page.getByRole("button", { name: "make it sunset" }).click();
  await page.getByRole("button", { name: "Refine", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Refined", exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(page).not.toHaveURL(new RegExp(requestId));

  // Library holds both sets.
  await page.goto("/library");
  await expect(page.locator('a[href^="/results/"]')).toHaveCount(8);

  // A stranger reports the downloaded image (no account needed).
  const anon = await browser.newContext();
  const anonPage = await anon.newPage();
  await anonPage.goto("/takedown");
  await anonPage.getByLabel("Your name").fill("Jordan Requester");
  await anonPage.getByLabel("Your email").fill("jordan@example.com");
  await anonPage.getByLabel(/A copy or screenshot/).setInputFiles({ name: "found.jpg", mimeType: "image/jpeg", buffer: file });
  await anonPage.getByLabel("What's wrong").fill("This image shows me and I never agreed to it.");
  await anonPage.getByRole("checkbox").check();
  await anonPage.getByRole("button", { name: "Send removal request" }).click();
  const number = (await anonPage.getByText(/^Request TD-/).textContent())!.replace("Request ", "").trim();
  expect(number).toMatch(/^TD-\d{6}-[A-Z0-9]{5}$/);
  await anon.close();

  // An admin sees the 48-hour clock and removes the image and its copies.
  await db.query("update users set role = 'admin' where email = $1", [email]);
  await page.goto("/admin/takedowns");
  await expect(page.getByText(/h left/).first()).toBeVisible();
  await page.getByRole("link", { name: number }).click();
  await expect(page.getByText("by c2pa")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Remove matched images and copies" }).click();
  await expect(page.getByText("removed", { exact: true }).first()).toBeVisible();
  const { rows: removed } = await db.query("select count(*)::int as n from results where removed_by_takedown_id is not null");
  expect(removed[0].n).toBeGreaterThanOrEqual(1);
  const { rows: audit } = await db.query(
    "select count(*)::int as n from audit_log where action in ('view_user_image','view_takedown_evidence')",
  );
  expect(audit[0].n).toBeGreaterThan(0);

  // Metrics page renders with logged costs and latency.
  await page.goto("/admin");
  await expect(page.getByText("Cost and latency by call")).toBeVisible();

  // Account deletion removes the selfie, uploads and results.
  await page.goto("/settings");
  await page.getByLabel("Type DELETE to confirm").fill("DELETE");
  await page.getByRole("button", { name: "Delete my account and data" }).click();
  await expect(page).toHaveURL(/sign-in\?deleted=1/);
  let gone = false;
  for (let i = 0; i < 60 && !gone; i++) {
    const { rows } = await db.query("select count(*)::int as n from users where email = $1", [email]);
    gone = rows[0].n === 0;
    if (!gone) await new Promise((r) => setTimeout(r, 500));
  }
  expect(gone).toBe(true);
});

test("disallowed scene text is refused before any credit is spent", async ({ page }) => {
  const email = `e2e-rules-${Date.now()}@example.com`;
  await signUp(page, email);
  await page.goto("/create");
  await page.getByTestId("photo-input").setInputFiles(fixture("me.jpg"));
  await expect(page.getByText("matched your selfie")).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByLabel(/describe your own scene/i).fill("me on a yacht with Taylor Swift");
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.locator("section").getByRole("button", { name: "Generate" }).click();
  await expect(page.getByText("We can't add real or famous people")).toBeVisible();
  const { rows } = await db.query("select credits from users where email = $1", [email]);
  expect(rows[0].credits).toBe(2);
});
