// Tools → Monsters' "Suggest troops for my levels" and saved armies: the
// account's levels set (default G8 · S8 · M8 · E7 — saved per account, so this
// writes them to the run copy), an empty army at a target, the button pressed,
// the search(es) waited out, then the army saved under a name (the saved-army
// select shows it). Full-page shots; reports the rows kept, overflow and page
// errors.
//   node .claude/skills/local-ui-check/monster-levels.cjs [langs] [target name] [level] [g,s,m,e]
//   MARCH=lead,dom,auth types what the march holds (MARCH_SHAPE, default captains:1).
// Saved as <RUN_DIR>/snaps/monsters-levels-<vp>-<lang>[-light].png.
const fs = require('fs');
const path = require('path');
const { RUN_DIR, BASE, pageUrl, launch, newContext, settle } = require('./common.cjs');

const [langsArg = 'en,ru', name = 'Rare Elf squad', levelArg = '20', levelsArg = '8,8,8,7'] = process.argv.slice(2);
const [g, s, m, e] = levelsArg.split(',').map(Number);
const DRAFT = { target: { name, level: Number(levelArg), variant: 0 }, rows: [], countMode: 'auto', eventPct: null, bonusesAt: null, bonusesNote: null, decimalComma: false };
// MARCH="160712,37221,77668": what the march holds, typed (Leadership, Dominance, Authority) for a one-captain attack.
if (process.env.MARCH) {
  const [lead, dom, auth] = process.env.MARCH.split(',').map(Number);
  DRAFT.marchTyped = { [process.env.MARCH_SHAPE || 'captains:1']: { lead, dom, auth } };
}

(async () => {
  const outDir = path.join(RUN_DIR, 'snaps');
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await launch();
  for (const lang of langsArg.split(',')) {
    for (const vp of ['desk', 'phone']) {
      for (const theme of ['dark', 'light']) {
        const ctx = await newContext(browser, lang, vp, { theme });
        await ctx.request.put(`${BASE}/api/auth/theme`, { data: { theme: theme === 'dark' ? 'oled' : 'light' } }).catch(() => {});
        await ctx.request.put(`${BASE}/api/tools/citadel-levels`, { data: { g, s, m, e, span: 2 } }).catch(() => {});
        await ctx.addInitScript((d) => { try { localStorage.setItem('tbcc.monsters.draft.v1', d); } catch { /* */ } }, JSON.stringify(DRAFT));
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (er) => errors.push(String(er)));
        page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
        await page.goto(BASE + pageUrl('monsters'), { waitUntil: 'networkidle' });
        await settle(page);
        const t0 = Date.now();
        await page.click('[data-mon-action="suggest-levels"]');
        let last = '';
        for (let i = 0; i < 240; i++) {
          await page.waitForTimeout(500);
          const now = await page.evaluate(() => `${document.querySelectorAll('.citadel-row[data-row]').length}|${!!document.querySelector('.search-progress')}`);
          if (now === last && now.endsWith('|false')) break;
          last = now;
        }
        const took = ((Date.now() - t0) / 1000).toFixed(1);
        // Save it (the name prompt), so the select shows a saved army and Delete.
        page.once('dialog', (d) => d.accept('Elf 20 test').catch(() => {}));
        await page.click('[data-mon-action="save"]');
        const input = page.locator('.modal-overlay .modal-input').first();
        if (await input.count()) {
          await input.fill(`Elf ${levelArg} ${vp} ${theme}`);
          await page.keyboard.press('Enter');
        }
        await page.waitForTimeout(800);
        const choice = page.locator('.modal-overlay button').filter({ hasText: /Replace|Заменить/ });
        if (await choice.count()) { await choice.first().click(); await page.waitForTimeout(600); }
        await page.evaluate(() => document.querySelectorAll('details').forEach((d) => { d.open = true; }));
        await page.waitForTimeout(300);
        const rows = await page.evaluate(() => [...document.querySelectorAll('.citadel-row[data-row]')].map((r) => `${r.querySelector('.citadel-troop-name')?.textContent} ${r.querySelector('[data-field="count"]')?.value}`));
        const saved = await page.evaluate(() => document.querySelector('[data-mon="preset"]')?.selectedOptions?.[0]?.textContent ?? '');
        const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        const out = path.join(outDir, `monsters-levels-${vp}-${lang}${theme === 'light' ? '-light' : ''}.png`);
        await page.screenshot({ path: out, fullPage: true });
        console.log(`${lang} ${vp} ${theme}: ${took}s, ${rows.length} rows: ${rows.join(', ')}; saved "${saved}"; overflow ${over}px${errors.length ? `; errors: ${errors.join(' | ')}` : ''} → ${out}`);
        await ctx.close();
      }
    }
  }
  await browser.close();
})().catch((er) => { console.error(er); process.exit(1); });
