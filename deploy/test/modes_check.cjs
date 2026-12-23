// Regression checks of 2026-12-23: every role on phone, tablet and desktop, plus the bugs found that day.
// Data comes from the API; each check drives the real screens. Prints ok or FAIL per check.
//   cd deploy && NODE_TLS_REJECT_UNAUTHORIZED=0 NODE_PATH=<dir with playwright-core> BASE=https://localhost:8443 node test/modes_check.cjs [screenshot dir]
const { chromium } = require("playwright-core");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const BASE = process.env.BASE || "https://localhost";
const OUT = process.argv[2] || "/tmp/sc-modes";
const RUN = Date.now().toString(36);
const PASSWORD = "password-123";
fs.mkdirSync(OUT, { recursive: true });

let passed = 0;
const failed = [];
const check = (ok, name, detail = "") => {
  if (ok) passed++;
  else failed.push(name);
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
};

async function raw(token, method, p, body) {
  const form = body instanceof FormData;
  const res = await fetch(`${BASE}/api/v1${p}`, {
    method,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && !form && { "Content-Type": "application/json" }) },
    body: body && (form ? body : JSON.stringify(body)),
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}
async function call(...a) {
  const r = await raw(...a);
  if (r.status >= 300) throw new Error(`${a[1]} ${a[2]} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body?.data;
}
const psql = (sql) =>
  execFileSync("docker", ["compose", "exec", "-T", "db", "sh", "-c", 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$0"', sql]).toString().trim();
const login = async (email) => (await call(null, "POST", "/auth/login", { email, password: PASSWORD })).access_token;
const account = async (name, role) => {
  const email = `${name.toLowerCase().replace(/\W/g, "")}-${RUN}@test.id`;
  await call(null, "POST", "/auth/register", { email, password: PASSWORD, full_name: name });
  if (role) psql(`UPDATE users SET role = '${role}' WHERE email = '${email}'`);
  const token = await login(email);
  return { name, email, token, id: (await call(token, "GET", "/me")).id };
};
const inHours = (h) => new Date(Date.now() + h * 3600_000).toISOString();
const match = (over = {}) => ({
  title: "Uji mode", location_name: "GOR Uji", location_maps_url: "https://maps.app.goo.gl/test", starts_at: inHours(24), duration_hours: 3,
  capacity: 12, match_type: "intermediate", racket_provided: false, shuttlecock_provided: true, price_idr: 40000, court_cost_per_hour_idr: 50000, ...over,
});

(async () => {
  const boss = await account("Super Uji", "superadmin");
  const admin = await account("Admin Uji", "admin");
  const host = await account("Host Uji", "host");
  const member = await account("Member Uji Dengan Nama Panjang Sekali");
  const other = await account("Member Dua");
  const newMatch = async (over) => (await call(boss.token, "POST", "/matches", match(over))).id;
  const ask = async (who, m) => (await call(who.token, "POST", `/matches/${m}/join-requests`, {})).id;
  const approve = (r) => call(boss.token, "POST", `/join-requests/${r}/approve`);

  console.log("1. API rules");
  {
    const fin = () => call(admin.token, "GET", "/finance/summary");
    const before = await fin();
    const m = await newMatch({ title: "Tunai batal" });
    const paid = await ask(member, m);
    await approve(paid);
    const lock = await raw(boss.token, "PATCH", `/matches/${m}`, { price_idr: 55000 });
    check(lock.status === 409 && lock.body.error.code === "PRICE_LOCKED", "price locked while a player is asked to pay (AC-F3-04)", `got ${lock.status}`);
    await call(admin.token, "POST", `/join-requests/${paid}/mark-paid`);
    await ask(other, m); // never paid
    await call(boss.token, "POST", `/matches/${m}/cancel`);
    const after = await fin();
    check(after.cash_in_idr - before.cash_in_idr === 40000, "cancelled match: cash received stays in Kas masuk", `${after.cash_in_idr - before.cash_in_idr}`);
    check(after.fee_income_idr === before.fee_income_idr, "cancelled match: refund brings registration back to where it was", `${after.fee_income_idr - before.fee_income_idr}`);
    for (const [kind, key] of [["cash_in", "cash_in_idr"], ["registration", "fee_income_idr"]]) {
      const rows = await call(admin.token, "GET", `/finance/details?kind=${kind}`);
      check(rows.reduce((a, r) => a + r.amount_idr, 0) === after[key], `${kind} details add up to the block`);
    }
    const said = async (who) => (await call(who.token, "GET", "/notifications")).find((n) => n.kind === "match_cancelled").payload.body;
    check(/dikembalikan/.test(await said(member)), "paid player is told about the refund");
    check(!/dikembalikan/.test(await said(other)), "unpaid player is not promised a refund");
  }
  {
    // 02:00 WIB on the first day of the range is still the day before in UTC.
    const [y, mo] = new Date(Date.now() + 7 * 3600_000).toISOString().split("-").map(Number);
    const day = new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 10);
    const early = await newMatch({ title: "Dini hari", starts_at: `${day}T02:00:00+07:00` });
    const has = async (q) => (await call(null, "GET", `/matches?${q}`)).some((x) => x.id === early);
    check(await has(`from=${day}&to=${day}`), "range starts at midnight in Jakarta");
    const prev = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    check(!(await has(`from=${prev}&to=${prev}`)), "range ends at midnight in Jakarta");
  }
  {
    const wa = await raw(null, "POST", "/auth/register", { email: `wa-${RUN}@test.id`, password: PASSWORD, full_name: "Wa", whatsapp_number: "123" });
    check(wa.status === 422 && wa.body.error.fields.whatsapp_number, "register refuses a bad WhatsApp number", `got ${wa.status}`);
    const me = await raw(member.token, "PATCH", "/me", { whatsapp_number: "bukan nomor" });
    check(me.status === 422, "profile refuses a bad WhatsApp number", `got ${me.status}`);
    const ok = await raw(member.token, "PATCH", "/me", { whatsapp_number: "0812-3456-7890" });
    check(ok.status < 300, "profile accepts a good WhatsApp number");
    const cleared = await raw(member.token, "PATCH", "/me", { whatsapp_number: "" });
    check(cleared.status < 300 && (await call(member.token, "GET", "/me")).whatsapp_number === null, "profile clears the WhatsApp number");
    const holder = (await call(boss.token, "GET", "/settings")).pay_holder;
    const partial = await raw(boss.token, "PATCH", "/settings", { pay_holder: `x-${RUN}`, min_topup_idr: 0 });
    check(partial.status === 422 && (await call(boss.token, "GET", "/settings")).pay_holder === holder, "a refused settings change saves nothing");
    for (const p of ["/notifications?cursor=x", "/users?cursor=x", "/history?cursor=x", "/wallets/me/transactions?cursor=x", "/join-requests?cursor=x"]) {
      const r = await raw(boss.token, "GET", p);
      check(r.status === 422, `bad cursor is a 422: ${p}`, `got ${r.status}`);
    }
  }

  const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/chromium", args: ["--no-sandbox"] });
  const errors = [];
  const watch = (page, who) => {
    page.on("pageerror", (e) => errors.push(`${who} ${page.url().replace(BASE, "")}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && !/status of (4|5)\d\d|ERR_FAILED/.test(m.text()) && errors.push(`${who} ${page.url().replace(BASE, "")}: ${m.text()}`));
  };
  const context = async (who, opts = {}) => {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 }, ...opts });
    const page = await ctx.newPage();
    watch(page, who?.name ?? "signed out");
    if (who) {
      await page.goto(BASE + "/login", { waitUntil: "networkidle" });
      await page.getByLabel("Email").fill(who.email);
      await page.getByLabel(/^Password/).fill(PASSWORD);
      await page.getByRole("button", { name: "Masuk" }).click();
      await page.getByRole("heading", { name: /Siap turun/ }).waitFor();
    }
    return { ctx, page };
  };
  const settled = (page) => page.waitForLoadState("networkidle").catch(() => {});

  // Data for the screens: one match in every state the member can meet.
  const longTitle = "Main bareng Sabtu malam GOR Bulungan bersama komunitas";
  const held = await newMatch({ title: longTitle, starts_at: inHours(48), price_idr: 75000 }); // more than the member's refund, so it stays unpaid
  await approve(await ask(member, held));
  const withdrawn = await newMatch({ title: "Batal sendiri" });
  await call(member.token, "POST", `/join-requests/${await ask(member, withdrawn)}/cancel`);
  const refused = await newMatch({ title: "Ditolak dulu" });
  await call(boss.token, "POST", `/join-requests/${await ask(member, refused)}/reject`);
  await ask(other, held); // one pending request for the approvals page
  const board = await newMatch({ title: "Rotasi", price_idr: 0, starts_at: inHours(3) });
  const names = ["Andi", "Budi", "Citra", "Dewi", "Bambang Kusumonegoro Wicaksono", "Fajar"];
  const seats = [await ask(member, board)];
  for (const n of names) seats.push(await ask(await account(n), board));
  for (const r of seats) await approve(r);
  psql(`UPDATE matches SET starts_at = now() - interval '1 hour' WHERE id = '${board}'`);
  await call(boss.token, "POST", `/wallets/${other.id}/credits`, { amount_idr: 90000, note: "Uji" });
  const R = `/matches/${board}/rotation`;
  await call(boss.token, "POST", `${R}/players`, { join_request_ids: seats, state: "waiting" });
  const b = await call(boss.token, "POST", `${R}/courts/1/next`);
  const game = b.games.find((g) => g.court === 1).id;
  await call(boss.token, "POST", `${R}/games/${game}/start`);

  console.log("2. Every role, page and screen size");
  const PAGES = {
    "signed out": ["/", "/login", "/register", "/forgot", "/reset?token=x", "/verify?token=x", "/profile", "/wallet", `/matches/${held}`],
    member: ["/", "/requests", "/wallet", "/payments", "/history", "/notifications", "/profile", "/admin", `/matches/${held}`, `/matches/${board}`],
    host: ["/", "/approvals", "/matches/new", "/profile", `/matches/${board}`],
    admin: ["/", "/requests", "/approvals", "/wallet", "/payments", "/history", "/admin", "/matches/new", `/matches/${held}`, `/matches/${held}/edit`, `/matches/${board}`],
    superadmin: ["/admin", "/wallet", `/matches/${held}`, `/matches/${board}`],
  };
  const SCREENS = {
    desktop: { viewport: { width: 1280, height: 800 } },
    wide: { viewport: { width: 1920, height: 1080 } },
    tablet: { viewport: { width: 820, height: 1180 }, isMobile: true },
    android: { viewport: { width: 393, height: 851 }, isMobile: true },
    iphone: { viewport: { width: 390, height: 664 }, isMobile: true },
    small: { viewport: { width: 320, height: 640 }, isMobile: true },
    landscape: { viewport: { width: 844, height: 390 }, isMobile: true },
  };
  // The page clips sideways overflow, so scrollWidth hides it: look for elements cut by the screen edge.
  const cut = (page) =>
    page.evaluate(() => {
      const bad = [];
      for (const el of document.querySelectorAll("main *, header *, dialog[open] *")) {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || (r.right <= innerWidth + 1 && r.left >= -1)) continue;
        if (getComputedStyle(el).visibility === "hidden" || el.closest("[aria-hidden=true], svg")) continue;
        let p = el.parentElement;
        while (p && !/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowX)) p = p.parentElement;
        if (p && p !== document.body && p !== document.documentElement) continue;
        bad.push(`${el.tagName.toLowerCase()} "${(el.textContent || "").trim().slice(0, 30)}" ${Math.round(r.left)}..${Math.round(r.right)}`);
      }
      return bad.slice(0, 3);
    });
  // Controls smaller than 24 px (WCAG 2.2 target size), text links aside.
  const tiny = (page) =>
    page.evaluate(() =>
      [...document.querySelectorAll("main button, main select, main input:not([type=checkbox]):not([type=file]):not([type=radio])")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 1 && (r.height < 24 || r.width < 24);
        })
        .map((el) => `${el.tagName} ${el.getAttribute("aria-label") || el.textContent}`)
        .slice(0, 3),
    );
  const roles = { "signed out": null, member, host, admin, superadmin: boss };
  // SKIP_SCREENS=1 runs only the flows
  if (!process.env.SKIP_SCREENS) await Promise.all(
    Object.entries(roles).map(async ([role, who]) => {
      const computer = await context(who);
      const phone = await context(who, { viewport: SCREENS.android.viewport, hasTouch: true, isMobile: true });
      for (const [screen, o] of Object.entries(SCREENS)) {
        const { page } = o.isMobile ? phone : computer;
        await page.setViewportSize(o.viewport);
        for (const p of PAGES[role]) {
          await page.goto(BASE + p);
          const heading = await page.locator("h1, h2, [role=alert], main p").first().waitFor({ timeout: 15000 }).then(() => true, () => false);
          await settled(page);
          const vw = await page.evaluate(() => innerWidth);
          const bad = vw !== o.viewport.width ? [`page is ${vw}px wide`] : heading ? [...(await cut(page)), ...(await tiny(page)).map((x) => `tiny ${x}`)] : ["empty page"];
          if (bad.length) check(false, `${role} ${screen} ${p.replace(/[0-9a-f-]{36}/, ":id")}`, bad.join(" | "));
          else passed++;
          const name = `${role.replace(" ", "")}-${screen}${p.replace(/[0-9a-f-]{36}/, p.includes(board) ? "rotasi" : "detail").replace(/[/?=]/g, "-")}`;
          await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
        }
      }
      await computer.ctx.close();
      await phone.ctx.close();
    }),
  );

  console.log("3. Member flows");
  {
    const { ctx, page } = await context(member, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await page.goto(BASE + "/requests");
    const pay = page.getByRole("button", { name: "Bayar sekarang" });
    await pay.waitFor();
    for (const [w, h] of [[390, 844], [820, 1180]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(200);
      const g = await page.evaluate(() => {
        const bar = [...document.querySelectorAll("li div")].find((d) => getComputedStyle(d).position === "fixed").getBoundingClientRect();
        const last = document.querySelector("main ul > li:last-child").getBoundingClientRect();
        return { bar: bar.bottom, tab: document.querySelector("nav.tab-bar").getBoundingClientRect().top, last: last.bottom, top: bar.top };
      });
      check(g.bar <= g.tab + 1, `payment bar sits above the tab bar at ${w}px`, `${g.bar} > ${g.tab}`);
      check(g.last <= g.top + 1, `last request is not covered by the payment bar at ${w}px`, `${g.last} > ${g.top}`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await pay.click();
    await page.getByRole("dialog").waitFor();
    check((await cut(page)).length === 0, "payment dialog fits the phone", (await cut(page)).join(" | "));
    await page.screenshot({ path: path.join(OUT, "flow-pay-dialog.png") });
    for (const [id, what] of [[withdrawn, "withdrawing"], [refused, "a rejection"]]) {
      await page.goto(`${BASE}/matches/${id}`);
      const again = page.getByRole("button", { name: "Minta gabung" });
      const can = await again.waitFor({ timeout: 5000 }).then(() => true, () => false);
      check(can, `can ask again after ${what}`);
      if (can) {
        await again.click();
        check(await page.getByText("Menunggu persetujuan").first().waitFor({ timeout: 5000 }).then(() => true, () => false), `asking again after ${what} works`);
      }
    }
    await ctx.close();
  }
  {
    const { ctx, page } = await context(null, { viewport: { width: 390, height: 844 } });
    await page.goto(`${BASE}/matches/${held}`);
    await page.locator("aside").getByRole("link", { name: "Buat akun" }).click();
    await page.getByRole("heading", { name: "Buat akun" }).waitFor();
    await settled(page);
    await page.locator("nav").getByRole("link", { name: "Masuk" }).click();
    await page.getByRole("heading", { name: "Masuk" }).waitFor();
    await page.getByLabel("Email").fill(other.email);
    await page.getByLabel(/^Password/).fill(PASSWORD);
    await page.getByRole("button", { name: "Masuk" }).click();
    await page.waitForFunction(() => !location.pathname.startsWith("/login"), null, { timeout: 15000 });
    check(page.url().endsWith(held), "sign-in tab still returns to the match (AC-F1-11)", page.url());
    await ctx.close();
  }

  console.log("4. Session");
  {
    const { ctx, page } = await context(other);
    const inside = (pg) => pg.getByRole("link", { name: "Dompet" }).first().waitFor({ state: "attached", timeout: 8000 }).then(() => true, () => false);
    const tabs = [await ctx.newPage(), await ctx.newPage(), await ctx.newPage()];
    // phone-like latency: every tab asks with the same cookie before the first answer is back
    for (const x of tabs) await (await ctx.newCDPSession(x)).send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: -1, uploadThroughput: -1 });
    await Promise.all(tabs.map((x) => x.goto(BASE + "/")));
    const states = await Promise.all(tabs.map(inside));
    check(states.every(Boolean), "three tabs opened at once all stay signed in", states.join());
    for (let i = 0; i < 6; i++) {
      page.goto(BASE + "/").catch(() => {});
      await page.waitForRequest((r) => r.url().includes("/auth/refresh"), { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(i * 4);
    }
    await page.goto(BASE + "/");
    check(await inside(page), "quick reloads keep the member signed in");
    // The server is briefly away (a deploy): the retry must bring the session back.
    const c2 = await context(other);
    let down = true;
    await c2.page.route("**/api/v1/**", (r) => (down ? r.fulfill({ status: 502, body: "" }) : r.continue()));
    await c2.page.goto(BASE + "/");
    const retry = c2.page.getByRole("button", { name: "Coba lagi" }).first();
    await retry.waitFor();
    down = false;
    await retry.click();
    check(await inside(c2.page), "a short server outage does not sign the member out");
    await c2.ctx.close();
    await ctx.close();
  }

  console.log("5. Admin flows");
  {
    const { ctx, page } = await context(boss);
    const from = errors.length;
    await page.getByRole("link", { name: "Admin" }).first().click();
    await page.getByRole("tab", { name: "Anggota", exact: true }).click();
    await page.getByRole("button", { name: "Buka" }).first().waitFor();
    await page.getByRole("link", { name: "Kalender" }).first().click();
    await page.getByRole("link", { name: "Buat pertandingan" }).first().click();
    const form = await page.getByLabel("Judul").waitFor({ timeout: 8000 }).then(() => true, () => false);
    check(form && errors.length === from, "match form opens after the member list", errors.slice(from).join(" | "));
    if (form) {
      await page.getByLabel("Cari host (nama atau email)").fill("Host Uji");
      check(await page.getByRole("button", { name: "Pilih" }).first().waitFor({ timeout: 5000 }).then(() => true, () => false), "host search finds a host");
    }
    await page.goto(BASE + "/admin");
    await page.getByRole("tab", { name: "Pengaturan" }).click();
    const min = page.getByLabel("Minimal top-up (Rp)");
    const old = await min.inputValue();
    await min.fill(String(Number(old) + 1));
    await page.getByRole("button", { name: "Simpan" }).click();
    await page.waitForTimeout(2000);
    check(await page.getByText("Tersimpan.").isVisible(), "saving settings keeps the confirmation on screen");
    await call(boss.token, "PATCH", "/settings", { min_topup_idr: Number(old) });
    await call(other.token, "POST", "/donations", { amount_idr: 5000 });
    await page.goto(BASE + "/admin");
    await page.getByRole("button", { name: /Donasi/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Total").waitFor();
    check(!/\bdonation\b/.test(await dialog.innerText()), "finance details are in Indonesian");
    await ctx.close();
  }

  console.log("6. Full-screen counter");
  {
    const { ctx, page } = await context(boss, { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
    await page.goto(`${BASE}/matches/${board}`);
    await page.getByRole("button", { name: "Layar penuh" }).click();
    const screen = page.getByRole("region", { name: "Lapangan 1" });
    await screen.waitFor();
    for (const [w, h, tag] of [[844, 390, "landscape"], [390, 844, "portrait"], [320, 568, "small"], [1280, 800, "desktop"]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(200);
      const bad = await page.evaluate(() => {
        const reg = document.querySelector('[role=region][aria-label="Lapangan 1"]');
        const out = [...reg.querySelectorAll("button, span, p")].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width && (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1);
        });
        // the round undo button must not sit on the score
        for (const undo of reg.querySelectorAll("button.absolute")) {
          const u = undo.getBoundingClientRect();
          const s = undo.previousElementSibling.querySelector(".mono").getBoundingClientRect();
          if (u.left < s.right && u.right > s.left && u.top < s.bottom - s.height * 0.1 && u.bottom > s.top) out.push(undo);
        }
        return out.map((el) => el.getAttribute("aria-label") || el.textContent);
      });
      check(bad.length === 0, `counter fits ${tag}`, bad.join(" | "));
      await page.screenshot({ path: path.join(OUT, `counter-${tag}.png`) });
    }
    // On a slow phone connection a finished tap must show the new score at once.
    await page.route("**/api/v1/matches/*/rotation", async (r) => {
      await new Promise((f) => setTimeout(f, 1500));
      await r.continue();
    });
    const half = screen.getByRole("button", { name: /^Tambah poin Biru/ });
    await half.click();
    await half.and(page.locator(":enabled")).waitFor();
    check(/: 1$/.test(await half.getAttribute("aria-label")), "the score is up to date as soon as the next tap is possible", await half.getAttribute("aria-label"));
    await page.unroute("**/api/v1/matches/*/rotation");
    await page.route("**/point", (r) => r.abort());
    await half.click();
    await page.waitForTimeout(500);
    const seen = await page.evaluate(() => {
      const a = document.querySelector('[role=region][aria-label="Lapangan 1"] [role=alert]');
      if (!a) return false;
      const r = a.getBoundingClientRect();
      return a.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
    check(seen, "a failed tap shows an error on the full-screen counter");
    await ctx.close();
  }

  check(errors.length === 0, "no script errors on any screen", [...new Set(errors)].slice(0, 6).join(" | "));
  await browser.close();
  console.log(`\n${passed} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
