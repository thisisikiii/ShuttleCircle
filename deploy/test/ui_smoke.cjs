// UI smoke test: registers a user, promotes it, then walks the main screens at phone,
// tablet and desktop widths. Fails on horizontal scroll, console errors or a missing heading.
//   cd deploy && NODE_PATH=<dir with playwright-core> node test/ui_smoke.cjs [screenshot dir]
const { chromium } = require("playwright-core");
const { execFileSync } = require("child_process");
const path = require("path");

const BASE = process.env.BASE || "https://localhost";
const OUT = process.argv[2] || "/tmp/sc-shots";
const SIZES = { phone: [375, 812], tablet: [768, 1024], desktop: [1280, 800] };
const PAGES = ["/", "/requests", "/approvals", "/wallet", "/payments", "/history", "/notifications", "/admin", "/profile", "/matches/new"];

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/chromium", args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const problems = [];
  page.on("console", (m) => m.type() === "error" && !/401|403/.test(m.text()) && problems.push(`console: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));

  // Signed out: the calendar opens straight away (DEC-027), then register through the real form.
  await page.goto(BASE + "/");
  await page.getByRole("heading", { name: /Siap turun/ }).waitFor();
  await page.screenshot({ path: path.join(OUT, "signed-out-calendar.png") });
  const email = `ui-${Date.now()}@test.id`;
  await page.goto(BASE + "/register");
  await page.getByLabel("Nama lengkap").fill("Uji Tampilan");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel(/^Password/).fill("password-123");
  await page.getByRole("button", { name: "Buat akun" }).click();
  await page.getByRole("heading", { name: /Siap turun/ }).waitFor();
  execFileSync("docker", ["compose", "exec", "-T", "api", "shuttlecircle", "create-superadmin", "--email", email]);
  await page.reload(); // a reload refreshes the session, which picks up the new role

  let checks = 0;
  // Top nav (2026-11-30 fix): no label breaks onto a second line, nothing overflows, every page is reachable.
  for (const width of [1920, 1440, 1280, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(BASE + "/admin");
    await page.locator("h1").first().waitFor();
    const r = await page.evaluate(() => {
      const bad = [];
      const oneLine = (el, what) => {
        const rects = [...el.getClientRects()].filter((x) => x.width > 1);
        if (rects.length > 1) bad.push(`${what} on ${rects.length} lines`);
      };
      oneLine(document.querySelector("header a[aria-label] span.text-xl"), "logo");
      const nav = document.querySelector("header nav");
      const shown = nav && nav.offsetParent !== null;
      if (shown) {
        for (const a of nav.querySelectorAll("a")) {
          const label = a.querySelector(":scope > span:last-child");
          if (label.getBoundingClientRect().width > 1) oneLine(label, `label ${a.title}`);
          const b = a.getBoundingClientRect();
          if (b.right > window.innerWidth || b.left < 0) bad.push(`${a.title} off screen`);
        }
      }
      return { bad, shown, links: shown ? nav.querySelectorAll("a").length : 0, overflow: document.documentElement.scrollWidth - window.innerWidth };
    });
    r.bad.forEach((b) => problems.push(`nav ${width}: ${b}`));
    if (r.overflow > 0) problems.push(`nav ${width}: horizontal overflow ${r.overflow}px`);
    let links = r.links;
    if (!r.shown) {
      await page.getByRole("button", { name: "Menu" }).click();
      links = await page.locator("#phone-menu a").count();
    }
    if (links !== 9) problems.push(`nav ${width}: ${links} of 9 pages reachable`);
    await page.screenshot({ path: path.join(OUT, `nav-${width}.png`), clip: { x: 0, y: 0, width, height: 64 } });
    checks++;
  }

  // Phone tab bar (2026-11-30): every page in the bar, scrolling inside the bar only, never widening the page.
  const tabBar = async (pg, label) => {
    for (const p of PAGES) {
      await pg.goto(BASE + p);
      await pg.locator("h1").first().waitFor({ timeout: 15000 }).catch(() => {});
      const w = await pg.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (w !== 0) problems.push(`${label} ${p}: page ${w}px wider than the screen`);
    }
    await pg.goto(BASE + "/admin");
    await pg.locator("h1").first().waitFor();
    const bar = pg.locator("nav.tab-bar");
    const info = await bar.evaluate((n) => {
      const on = n.querySelector("[aria-current]").getBoundingClientRect();
      const b = n.getBoundingClientRect();
      return { links: n.querySelectorAll("a").length, scrolls: n.scrollWidth > n.clientWidth, activeVisible: on.left >= b.left && on.right <= b.right, left: b.left, right: b.right, vw: document.documentElement.clientWidth };
    });
    if (info.links !== 9) problems.push(`${label}: tab bar has ${info.links} of 9 pages`);
    if (!info.activeVisible) problems.push(`${label}: current page not visible in the tab bar`);
    if (info.left !== 0 || Math.round(info.right) !== info.vw) problems.push(`${label}: tab bar not edge to edge`);
    if (info.vw < 600 && !info.scrolls) problems.push(`${label}: tab bar does not scroll`);
    for (const a of await bar.locator("a").all()) {
      await a.evaluate((el) => el.scrollIntoView({ inline: "start", block: "nearest" }));
      await pg.waitForTimeout(150);
      const hit = await a.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const x = Math.min(Math.max(r.x + r.width / 2, 1), innerWidth - 1);
        return r.left > -1 && r.right <= innerWidth + 1 && el.contains(document.elementFromPoint(x, r.y + r.height / 2));
      });
      if (!hit) problems.push(`${label}: ${await a.textContent()} not tappable`);
    }
    await pg.screenshot({ path: path.join(OUT, `tabbar-${label}.png`) });
    checks++;
  };
  for (const width of [390, 360, 414, 768]) {
    await page.setViewportSize({ width, height: 844 });
    await tabBar(page, String(width));
  }

  for (const [name, [width, height]] of Object.entries(SIZES)) {
    await page.setViewportSize({ width, height });
    for (const p of PAGES) {
      await page.goto(BASE + p);
      await page.locator("h1").first().waitFor({ timeout: 15000 }).catch(() => problems.push(`${name} ${p}: no h1`));
      await page.waitForLoadState("networkidle").catch(() => {});
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 0) problems.push(`${name} ${p}: horizontal overflow ${overflow}px`);
      await page.screenshot({ path: path.join(OUT, `${name}${p === "/" ? "-calendar" : p.replace(/\//g, "-")}.png`), fullPage: true });
      checks++;
    }
    // Open the first match from the calendar.
    await page.goto(BASE + "/");
    const first = page.locator('a[href^="/matches/"]:not([href$="/new"]):visible').first();
    await first.waitFor({ timeout: 15000 }).catch(() => {});
    if (await first.count()) {
      await first.click();
      await page.locator("h1").first().waitFor();
      await page.waitForLoadState("networkidle").catch(() => {});
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (overflow > 0) problems.push(`${name} match detail: horizontal overflow ${overflow}px`);
      await page.screenshot({ path: path.join(OUT, `${name}-match.png`), fullPage: true });
      checks++;
    } else problems.push(`${name}: no match link on calendar`);
  }

  // Phone: every page, Admin included, is reachable from the menu button (2026-11-30 fix).
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(BASE + "/");
  await page.getByRole("button", { name: "Menu" }).click();
  const menu = page.locator("#phone-menu");
  for (const label of ["Admin", "Notifikasi", "Status bayar", "Riwayat"]) {
    if (!(await menu.getByRole("link", { name: label }).isVisible())) problems.push(`phone menu: no ${label}`);
  }
  await page.screenshot({ path: path.join(OUT, "phone-menu.png") });
  await menu.getByRole("link", { name: "Admin" }).click();
  await page.getByRole("tab", { name: "Pengaturan" }).waitFor();
  for (const tab of ["Keuangan", "Pembayaran", "Anggota", "Undang", "WhatsApp", "Pengaturan"]) {
    const box = await page.getByRole("tab", { name: tab, exact: true }).boundingBox();
    if (!box || box.x < 0 || box.x + box.width > 375) problems.push(`phone admin tab ${tab} not fully visible`);
  }
  // Finance block opens its transactions.
  await page.getByRole("button", { name: /Kas masuk/ }).click();
  await page.getByRole("dialog").waitFor();
  await page.screenshot({ path: path.join(OUT, "phone-finance-detail.png") });
  checks += 2;

  // Last, because the copied session refreshes its token and signs the first context out.
  const { devices } = require("playwright-core");
  const iphone = await browser.newContext({ ...devices["iPhone 13"], ignoreHTTPSErrors: true, storageState: await ctx.storageState() });
  await tabBar(await iphone.newPage(), "iphone13");
  await iphone.close();

  await browser.close();
  console.log(`${checks} screens checked, ${problems.length} problems`);
  problems.forEach((p) => console.log("  PROBLEM:", p));
  process.exit(problems.length ? 1 : 0);
})();
