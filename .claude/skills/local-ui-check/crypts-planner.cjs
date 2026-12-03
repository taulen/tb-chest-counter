// Tools → Crypts' Tartaros tab with the Olympian Sigil planner filled in:
// node .claude/skills/local-ui-check/crypts-planner.cjs [langs] [sigils]
// Seeds the planner's remembered target, opens Tartaros, shoots the result
// tile and the planner per language on desktop and phone.
const path = require('path');
const fs = require('fs');
const { RUN_DIR, BASE, pageUrl, launch, newContext, settle, ensureServer } = require('./common.cjs');

const langs = (process.argv[2] || 'en').split(',');
const sigils = process.argv[3] || '40000';

(async () => {
  const outDir = path.join(RUN_DIR, 'snaps');
  fs.mkdirSync(outDir, { recursive: true });
  const server = await ensureServer();
  const browser = await launch();
  for (const lang of langs) {
    for (const vp of ['desk', 'phone']) {
      const ctx = await newContext(browser, lang, vp);
      await ctx.addInitScript((n) => {
        try {
          localStorage.setItem('tbcc.crypts.family.v1', 'tartaros');
          localStorage.setItem('tbcc.crypts.sigils-needed.v1', n);
        } catch { /* fine */ }
      }, sigils);
      const page = await ctx.newPage();
      await page.goto(BASE + pageUrl('crypts'), { waitUntil: 'networkidle' });
      await settle(page);
      for (const [sel, name] of [['.cr-result', 'result'], ['.cr-planner', 'planner']]) {
        const target = page.locator(`${sel} >> visible=true`).first();
        await target.scrollIntoViewIfNeeded();
        const out = path.join(outDir, `crypts-${name}-${vp}-${lang}.png`);
        await target.screenshot({ path: out });
        console.log(out.replace(/\\/g, '/'));
      }
      await ctx.close();
    }
  }
  await browser.close();
  await server.stop();
})();
