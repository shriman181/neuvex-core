// Chrome test of the Console's main workflows, at desktop and phone sizes.
//   npm run build -w @neuvex/console && npm run test:browser -w @neuvex/console
// Starts the local preview (in-memory Postgres, real gateway code, stand-in sign-in),
// drives it with Chrome through playwright-core, and saves screenshots to
// test/screenshots/. Uses CHROME_PATH, or Google Chrome where it's usually installed.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const PORT = 8792;
const BASE = `http://localhost:${PORT}`;
const shots = join(import.meta.dirname, "screenshots");
mkdirSync(shots, { recursive: true });
const chrome = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => p && existsSync(p));
if (!chrome) throw new Error("Chrome not found. Set CHROME_PATH.");

const server = spawn(process.execPath, ["--import", "tsx", "scripts/preview.mts"], { cwd: join(import.meta.dirname, ".."), env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("preview didn't start")), 60_000);
  server.stdout.on("data", (d) => String(d).includes("ready") && (clearTimeout(t), resolve()));
});

const browser = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox", "--no-proxy-server"] });
const problems = [];
let step = 0;
const check = (ok, what) => {
  step++;
  if (!ok) throw new Error(`Step ${step} failed: ${what}`);
  console.log(`✓ ${what}`);
};

async function person(name, email, viewport = { width: 1360, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push(`${email}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && !m.text().includes("401") && problems.push(`${email}: ${m.text()}`));
  await page.goto(`${BASE}/`);
  await page.waitForURL("**/signin**");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Sign in as this person" }).click();
  return { ctx, page };
}

const nav = (page, name) => page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name, exact: typeof name === "string" });
const shot = (page, name) => page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });

try {
  // 1-2. Sign in, keep the sample ticked, land in it.
  const { page } = await person("Ann Owner", "ann@acme.example");
  await page.waitForURL("**/welcome");
  await shot(page, "01-welcome");
  check(await page.getByLabel(/Add the Inboxly sample/).isChecked(), "the sample is ticked by default");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL("**/w/*");
  await page.locator("h1", { hasText: "Inboxly (sample)" }).waitFor();
  check(true, "signed in and landed in the sample");
  await nav(page, "Primitives").click();
  await page.getByText("email.list_messages").waitFor();
  check((await page.getByText("v1", { exact: true }).count()) === 3, "the sample has three published primitives");
  await shot(page, "02-sample-primitives");

  // 3. The test bench, allowed.
  await page.getByRole("link", { name: "email.list_messages" }).click();
  await page.getByRole("tab", { name: "Test bench" }).click();
  await page.getByRole("button", { name: "Run the check" }).click();
  await page.locator(".verdict-ok").waitFor();
  check((await page.locator(".result").innerText()).includes("[redacted]"), "list_messages is allowed and from.address comes back redacted");
  await shot(page, "03-test-bench-allowed");

  // 4. The test bench, denied.
  await nav(page, "Primitives").click();
  await page.getByRole("link", { name: "email.get_message" }).click();
  await page.getByRole("tab", { name: "Test bench" }).click();
  await page.locator(".chips input").first().fill("headers");
  await page.locator(".chips input").first().press("Enter");
  await page.getByRole("button", { name: "Run the check" }).click();
  await page.locator(".verdict-no").waitFor();
  check((await page.locator(".verdict-no").innerText()).includes("headers"), "asking get_message for headers is denied");
  await nav(page, "Audit log").click();
  await page.locator("h2", { hasText: "decisions" }).waitFor();
  check((await page.locator("tbody tr").count()) >= 9, "the audit log shows the sample's decisions and both tests");
  await page.locator("tbody tr").first().click();
  await page.getByRole("dialog").getByText("Fields asked for").waitFor();
  await shot(page, "04-audit-detail");
  await page.keyboard.press("Escape");

  // 5-6. A real workspace and the import.
  await page.goto(`${BASE}/workspaces`);
  await page.getByLabel("Company or product name").fill("Acme Mail");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.waitForURL(/\/w\/[0-9a-f-]{36}$/);
  await page.getByText("Ready", { exact: true }).waitFor({ timeout: 20_000 });
  check(true, "a new workspace gets its Neon project, step by step, then Ready");
  await shot(page, "05-workspace-ready");
  await nav(page, "Connect your app").click();
  await page.getByRole("button", { name: "Use the Inboxly example" }).click();
  await page.getByRole("button", { name: /Import 7 operations/ }).waitFor();
  await shot(page, "06-import-preview");
  await page.getByRole("button", { name: /Import 7 operations/ }).click();
  await page.waitForURL("**/primitives");
  await page.getByText("contacts.list_contacts").waitFor();
  check((await page.getByText("Not published").count()) === 7, "seven primitives imported as drafts, none published");

  // 7. Publish a version.
  await page.getByRole("link", { name: "email.list_messages" }).click();
  await page.getByRole("button", { name: "Publish…" }).click();
  await page.getByLabel("Why are you publishing it?").fill("First version from the import");
  await page.getByRole("dialog").getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByText("Published version 1").waitFor();
  check(true, "published version 1 with a note");
  await shot(page, "07-contract-published");

  // 8. A key, shown once.
  await nav(page, "API keys").click();
  await page.getByRole("button", { name: "Create key" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Create key" }).click();
  const key = await page.locator(".key-reveal code").innerText();
  check(key.startsWith("nvx_live_"), "a new key is shown once");
  await page.getByRole("button", { name: "I've saved it" }).click();
  await shot(page, "08-keys");

  // 9. Invite a developer; they accept in another browser.
  await nav(page, "Members").click();
  await page.getByRole("button", { name: "Create invite link" }).click();
  const link = await page.locator(".key-reveal code").innerText();
  const dev = await person("Dev Eloper", "dev@acme.example");
  await dev.page.waitForURL("**/welcome");
  await dev.page.goto(link);
  await dev.page.getByRole("button", { name: "Accept and join" }).click();
  await dev.page.waitForURL(/\/w\/[0-9a-f-]{36}$/);
  await dev.page.locator("h1", { hasText: "Acme Mail" }).waitFor();
  check((await nav(dev.page, "Members").count()) === 0, "the developer joined and can't see Members");

  // 12. Coming soon tabs, and every page at phone width.
  await nav(page, /Molds/).click();
  check(await page.getByText("Coming soon.").isVisible(), "Molds says coming soon");
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.addCookies((await page.context().cookies()).map((c) => ({ ...c })));
  const p2 = await phone.newPage();
  p2.on("pageerror", (e) => problems.push(`phone: ${e.message}`));
  const wsUrl = new URL(page.url()).pathname.replace(/\/molds$/, "");
  for (const [path, name] of [["", "home"], ["/primitives", "primitives"], ["/connect", "connect"], ["/keys", "keys"], ["/audit", "audit"], ["/usage", "usage"], ["/members", "members"], ["/settings", "settings"]]) {
    await p2.goto(`${BASE}${wsUrl}${path}`);
    await p2.locator("h1").first().waitFor();
    const overflow = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(overflow <= 1, `phone: ${name} fits the screen width`);
    await shot(p2, `phone-${name}`);
  }
  await p2.goto(`${BASE}/signin`);
} finally {
  await browser.close();
  server.kill();
}

if (problems.length) {
  console.error("Browser errors:\n" + problems.join("\n"));
  process.exit(1);
}
console.log(`\nAll ${step} browser checks passed. Screenshots: ${shots}`);
process.exit(0);
