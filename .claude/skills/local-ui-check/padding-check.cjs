// Find content sitting flush against — or running past — the edge of the card
// (or panel) it is in, and text too wide for its own box: a filter bar touching
// a card's side, a tile row butting into the header line, a group title put
// straight in an unpadded card body (Vaults, Dec 2026), a total too wide for a
// phone's two-up card (Resources, Dec 2026). Most come from content put in an
// unpadded `.card-body` (unpadded on purpose, so tables run full-bleed).
//
//   node .claude/skills/local-ui-check/padding-check.cjs [pages] [viewports]
//   node .claude/skills/local-ui-check/padding-check.cjs resadmin,admin desk
//   node .claude/skills/local-ui-check/padding-check.cjs --self-test
//
// Every run first checks itself against padding-fixture.html — real bugs it
// must report, false positives it must not — and stops if a rule misbehaves.
// Starts the local server itself when none is up (stops it after). English
// only: padding doesn't depend on the language. Every <details> is opened, and
// views behind a click are visited too (an event's Vaults/Hits views, each
// member-profile sheet). Each finding gets a cropped shot with the element
// outlined, in <RUN_DIR>/padding/.
const fs = require('fs');
const path = require('path');
const { RUN_DIR, BASE, VIEWPORTS, runInfo, pageUrl, allPageKeys, launch, newContext, settle, ensureServer, dataNote } = require('./common.cjs');

const args = process.argv.slice(2);
const SELF_TEST_ONLY = args.includes('--self-test');
const positional = args.filter((a) => !a.startsWith('--'));
const outDir = path.join(RUN_DIR, 'padding');

function measure() {
  const MIN_X = 8;   // px of breathing room expected from a side
  const MIN_Y = 6;   // and from the top / bottom
  const MIN_CELL = 4; // a table's text and header labels: tables run tighter, but never flush
  const PAST = 2;    // this far beyond an edge is "past" it, not merely flush
  const transparent = (c) => !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);
  const px = (v) => parseFloat(v) || 0;
  const invisible = (el) => el.closest('.visually-hidden, [hidden]')
    || el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false;
  const label = (el) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : [];
    return el.tagName.toLowerCase() + (cls.length ? '.' + cls.join('.') : '') + (el.id ? '#' + el.id : '');
  };
  const effectiveBg = (el) => {
    for (let a = el; a; a = a.parentElement) {
      const bg = getComputedStyle(a).backgroundColor;
      if (!transparent(bg)) return bg;
    }
    return '';
  };
  const sideBorder = (cs, s) => px(cs[`border${s}Width`]) > 0 && !transparent(cs[`border${s}Color`]);
  const hasSideBorders = (cs) => sideBorder(cs, 'Left') && sideBorder(cs, 'Right');
  const ownBg = (el, cs) => !transparent(cs.backgroundColor) && cs.backgroundColor !== effectiveBg(el.parentElement);
  // Draws a box you can see: a border, a background of its own, or a shadow.
  const drawsBox = (el, cs) => ['Top', 'Right', 'Bottom', 'Left'].some((s) => sideBorder(cs, s))
    || ownBg(el, cs) || (cs.boxShadow && cs.boxShadow !== 'none');
  const squareCorners = (cs) => ['TopLeft', 'TopRight', 'BottomLeft', 'BottomRight'].every((c) => px(cs[`border${c}Radius`]) === 0);
  const FORM = /^(INPUT|SELECT|TEXTAREA|BUTTON|IMG|CANVAS|VIDEO|svg|SVG)$/;
  const MEDIA = /^(IMG|CANVAS|VIDEO|svg|SVG)$/;
  const TABLEISH = /^(TABLE|THEAD|TBODY|TFOOT|TR|TH|TD|COLGROUP|COL|CAPTION)$/;
  // Panels whose items sit 3–4px in on purpose: a segmented control's pills
  // (the kit's .ui-seg and .ui-subtabs, Resources' tabs, Clans → In-game's
  // .invite-segmented) and the Might picker's highlighted rows.
  const DESIGNED_INSET = '.resources-tabs, .might-pick-list, .ui-seg, .ui-subtabs, .invite-segmented';

  const scrolls = (a, axis) => {
    const cs = getComputedStyle(a);
    const o = axis === 'x' ? cs.overflowX : cs.overflowY;
    if (o !== 'auto' && o !== 'scroll') return false;
    return axis === 'x' ? a.scrollWidth > a.clientWidth + 1 : a.scrollHeight > a.clientHeight + 1;
  };
  // Between the element and its panel, a box that actually scrolls on an axis
  // (the phone timeframe strip, a log): that axis's edges are the scroller's.
  const scrollAxes = (el, panel) => {
    const ax = { x: false, y: false };
    if (panel === el) return ax;
    for (let a = el.parentElement; a && a !== panel; a = a.parentElement) {
      if (scrolls(a, 'x')) ax.x = true;
      if (scrolls(a, 'y')) ax.y = true;
    }
    return ax;
  };

  // A panel draws an edge: a card, a card body, or any sizeable block with its
  // own side borders or a background of its own.
  const isPanel = (el) => {
    if (el.matches('.card, .card-body, .card-body-padded')) return true;
    if (FORM.test(el.tagName) || TABLEISH.test(el.tagName) || el.matches('a, summary, .card-header, .btn')) return false;
    const cs = getComputedStyle(el);
    if (!/^(block|flex|grid|flow-root)$/.test(cs.display)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 160 || r.height < 40) return false;
    return hasSideBorders(cs) || ownBg(el, cs);
  };
  const panelOf = (el) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) if (isPanel(a)) return a;
    return null;
  };
  const innerBox = (p) => {
    const r = p.getBoundingClientRect();
    const cs = getComputedStyle(p);
    return {
      L: r.left + px(cs.borderLeftWidth), R: r.right - px(cs.borderRightWidth),
      T: r.top + px(cs.borderTopWidth), B: r.bottom - px(cs.borderBottomWidth),
    };
  };
  // A panel that scrolls is measured against what it scrolls, not its window:
  // a log scrolled to its end has its first message cut by the scroll, not
  // sitting flush, and a sideways table's far column isn't past its edge.
  const frameOf = (p) => {
    const F = innerBox(p);
    if (scrolls(p, 'x')) { F.L -= p.scrollLeft; F.R = F.L + p.scrollWidth; }
    if (scrolls(p, 'y')) { F.T -= p.scrollTop; F.B = F.T + p.scrollHeight; }
    return F;
  };
  const contentBox = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      L: r.left + px(cs.borderLeftWidth) + px(cs.paddingLeft),
      R: r.right - px(cs.borderRightWidth) - px(cs.paddingRight),
    };
  };

  const unite = (b, r) => (b
    ? { left: Math.min(b.left, r.left), right: Math.max(b.right, r.right), top: Math.min(b.top, r.top), bottom: Math.max(b.bottom, r.bottom) }
    : { left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  // Glyph box of text, not its block box: a centred or padded label is judged
  // by where its letters are. Preserved spaces (pre-wrap) hang past a line's
  // end, so there each word is measured on its own.
  const range = document.createRange();
  const addText = (box, n) => {
    if (!n.textContent.trim()) return box;
    if (/pre-wrap|break-spaces/.test(getComputedStyle(n.parentElement).whiteSpace)) {
      const re = /\S+/g;
      let m;
      while ((m = re.exec(n.textContent))) {
        range.setStart(n, m.index);
        range.setEnd(n, m.index + m[0].length);
        for (const r of range.getClientRects()) if (r.width && r.height) box = unite(box, r);
      }
      return box;
    }
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) if (r.width && r.height) box = unite(box, r);
    return box;
  };
  const ownText = (el) => {
    let b = null;
    for (const n of el.childNodes) if (n.nodeType === 3) b = addText(b, n);
    return b;
  };
  // Everything a control holds: its text at any depth, and its pictures.
  const contents = (el) => {
    let b = null;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) if (!invisible(w.currentNode.parentElement)) b = addText(b, w.currentNode);
    for (const m of el.querySelectorAll('img, svg, canvas, video')) {
      const r = m.getBoundingClientRect();
      if (r.width && r.height && !invisible(m)) b = unite(b, r);
    }
    return b;
  };
  // What is left of a box after every box that clips it, from `from` up to
  // (not including) `stop`: a line-clamped name's hidden lines touch nothing.
  // `intentOnly`: only clips meant for text — an ellipsis, a line clamp, a
  // scroller — so text cut off by a plain overflow:hidden still counts.
  const clipped = (box, from, stop, intentOnly = false) => {
    // Copied field by field: a DOMRect's sides are getters, which { ...rect } drops.
    const b = { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
    for (let a = from; a && a !== stop; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const cx = cs.overflowX !== 'visible';
      const cy = cs.overflowY !== 'visible';
      if (!cx && !cy) continue;
      if (intentOnly) {
        const scroller = /auto|scroll/.test(cs.overflowX + cs.overflowY);
        const clamp = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
        if (!scroller && !clamp && cs.textOverflow !== 'ellipsis') continue;
      }
      const r = a.getBoundingClientRect();
      if (cx) { b.left = Math.max(b.left, r.left + px(cs.borderLeftWidth)); b.right = Math.min(b.right, r.right - px(cs.borderRightWidth)); }
      if (cy) { b.top = Math.max(b.top, r.top + px(cs.borderTopWidth)); b.bottom = Math.min(b.bottom, r.bottom - px(cs.borderBottomWidth)); }
    }
    return b.right - b.left > 0.5 && b.bottom - b.top > 0.5 ? b : null;
  };
  const blockOf = (el) => {
    for (let a = el; a; a = a.parentElement) if (!/^(inline|contents)$/.test(getComputedStyle(a).display)) return a;
    return el;
  };
  const boxedOf = (el) => {
    for (let a = el; a && a !== document.body; a = a.parentElement) if (drawsBox(a, getComputedStyle(a))) return a;
    return el;
  };

  for (const old of document.querySelectorAll('[data-pad-hit], [data-pad-flag], [data-pad-panel]')) {
    for (const at of ['data-pad-hit', 'data-pad-flag', 'data-pad-panel']) old.removeAttribute(at);
  }
  window.__padSeq = window.__padSeq || 0;
  const found = new Map();
  // Every hit is marked (the self-test reads the marks); the first of a group
  // carries an id on it and its panel, for the cropped shot.
  const report = (el, panel, kind, how, edges) => {
    el.setAttribute('data-pad-hit', '');
    const key = `${label(el)} ${how} ${label(panel)} [${edges.map((e) => e.split(' ')[0]).join(',')}]`;
    const prev = found.get(key);
    if (prev) { prev.count++; return; }
    const id = String(++window.__padSeq);
    el.setAttribute('data-pad-flag', id);
    panel.setAttribute('data-pad-panel', `${panel.getAttribute('data-pad-panel') || ''} ${id}`.trim());
    const text = (el.textContent || el.value || el.getAttribute('aria-label') || el.getAttribute('alt') || '').trim().replace(/\s+/g, ' ').slice(0, 50);
    // A panel that scrolls sideways is often the bug itself (a table too wide
    // for a phone scrolling a whole settings card), so say so.
    const note = scrolls(panel, 'x') ? `${label(panel)} scrolls sideways: ${panel.scrollWidth}px of content in ${panel.clientWidth}px` : '';
    found.set(key, { id, key, kind, edges: edges.join(', '), text, note, count: 1 });
  };

  // A card's own parts: their boxes are the card, never content in it.
  const CARD_PART = '.card, .card-header, .card-body, .card-body-padded, summary.card-header';
  for (const el of document.querySelectorAll('main *, #content *, .content *')) {
    if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
    if (/^(OPTION|SCRIPT|STYLE|BR|HR|COL)$/.test(el.tagName)) continue;
    if (invisible(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.position === 'absolute' || cs.position === 'fixed') continue;
    const own = ownText(el);

    // 1. Text wider than its own box that reaches a visible edge — the card
    //    it is in, a 150px card button too, which is no panel. Overflow into
    //    empty room (a clock's hour label wider than its column) is laid out
    //    that way. Ellipsis, line clamps and scrollers are meant; text cut off
    //    by a plain overflow:hidden is not. Table cells are layout-check's.
    if (own && (el.tagName === 'BUTTON' || !FORM.test(el.tagName)) && !TABLEISH.test(el.tagName) && !el.closest('td, th')) {
      const block = blockOf(el);
      const seen = clipped(own, el, block.parentElement, true);
      if (seen) {
        const C = contentBox(block);
        const holder = boxedOf(block);
        const H = innerBox(holder);
        const out = [];
        if (seen.left < C.L - 1 && seen.left - H.L < MIN_X) out.push(`left ${Math.round(seen.left - H.L)}${seen.left - H.L <= -PAST ? ' past' : ''}`);
        if (seen.right > C.R + 1 && H.R - seen.right < MIN_X) out.push(`right ${Math.round(H.R - seen.right)}${H.R - seen.right <= -PAST ? ' past' : ''}`);
        if (out.length && !scrolls(holder, 'x')) report(el, holder, 'spill', 'overflows into', out);
      }
    }

    // 2. Content flush with (or past) the edge of the panel it is in. A panel
    //    is checked twice: its own box against the panel around it (a tile
    //    butting into the header line), and its own text against itself (a
    //    sentence typed straight into an unpadded .card-body).
    const r = el.getBoundingClientRect();
    const checks = [];
    const cardPart = el.matches(CARD_PART);
    const panelEl = isPanel(el);
    if (cardPart || panelEl) {
      if (own && panelEl) checks.push({ kind: 'text', panel: el, box: () => clipped(own, el, el.parentElement) });
      if (!cardPart) checks.push({ kind: 'panel', panel: panelOf(el), box: (p) => clipped(r, el.parentElement, p) });
    } else if (FORM.test(el.tagName)) {
      checks.push({
        kind: 'control',
        panel: panelOf(el),
        box: (p, pw) => {
          const band = r.width >= pw - 2 && squareCorners(cs) && !sideBorder(cs, 'Left') && !sideBorder(cs, 'Right');
          if (el.tagName !== 'BUTTON' || (drawsBox(el, cs) && !band)) return clipped(r, el.parentElement, p);
          // A button that draws nothing (a ✕ centred in a full-height close
          // strip, a sort header's label), or a full-width square row (a
          // highlighted board row, like a table row), is only what it holds.
          const c = contents(el);
          return c ? clipped(c, el, p) : clipped(r, el.parentElement, p);
        },
      });
    } else if (!TABLEISH.test(el.tagName) && (hasSideBorders(cs) || ownBg(el, cs))) {
      checks.push({ kind: 'box', panel: panelOf(el), box: (p) => clipped(r, el.parentElement, p) });
    } else if (own) {
      checks.push({ kind: 'text', panel: panelOf(el), box: (p) => clipped(own, el, p) });
    }

    for (const { kind, panel, box: boxOf } of checks) {
      if (!panel || panel.matches(DESIGNED_INSET)) continue;
      const ax = scrollAxes(el, panel);
      if (ax.x && ax.y) continue;
      const P = frameOf(panel);
      const pw = P.R - P.L;
      const box = boxOf(panel, pw);
      if (!box) continue;
      const d = { left: box.left - P.L, right: P.R - box.right, top: box.top - P.T, bottom: P.B - box.bottom };
      // A picture filling its frame edge to edge is the frame's picture.
      if (MEDIA.test(el.tagName) && Object.values(d).every((v) => v <= 1)) continue;
      // Full-bleed bands (a table's header row, a divider, a table itself) span
      // the panel on purpose; only text or a control touching an edge is a fault
      // there. A band is flush with both sides — one running past a side isn't.
      if (kind !== 'text' && kind !== 'control' && Math.abs(d.left) <= PAST && Math.abs(d.right) <= PAST) continue;
      // A table's text and header labels sit at the table's own inset, which
      // runs tighter than a card's (7px on the Totals matrix) but never flush.
      const inCell = (kind === 'text' || kind === 'control') && el.closest('td, th') && panel.contains(el.closest('table'));

      const edges = [];
      for (const [side, min, axis] of [['left', MIN_X, 'x'], ['right', MIN_X, 'x'], ['top', MIN_Y, 'y'], ['bottom', MIN_Y, 'y']]) {
        if (ax[axis] || d[side] >= (inCell ? MIN_CELL : min)) continue;
        edges.push(`${side} ${Math.round(d[side])}${d[side] <= -PAST ? ' past' : ''}`);
      }
      if (edges.length) report(el, panel, kind, panel === el ? 'own text of' : 'in', edges);
    }
  }
  return [...found.values()];
}

/** Run measure() on the fixture: every real bug reported, no false positive. */
async function selfTest(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.setContent(fs.readFileSync(path.join(__dirname, 'padding-fixture.html'), 'utf8'));
  await page.evaluate(measure);
  const res = await page.evaluate(() => {
    const out = [];
    const name = (el) => el.closest('[data-case]')?.dataset.case || '?';
    const bugs = [...document.querySelectorAll('[data-expect="flag"]')];
    for (const el of bugs) if (!el.hasAttribute('data-pad-hit')) out.push(`MISSED a real bug — ${name(el)}`);
    const oks = [...document.querySelectorAll('[data-expect="ok"]')];
    for (const c of oks) {
      const hits = [c, ...c.querySelectorAll('[data-pad-hit]')].filter((e) => e.hasAttribute('data-pad-hit'));
      if (hits.length) out.push(`FALSE POSITIVE — ${c.dataset.case}: ${hits.map((h) => `${h.tagName.toLowerCase()} "${h.textContent.trim().slice(0, 30)}"`).join(', ')}`);
    }
    // Nothing outside the cases either; a second hit inside a bug's case is
    // shown, not failed (the bug is still the one to read).
    const extra = [];
    for (const h of document.querySelectorAll('[data-pad-hit]')) {
      const what = `${h.tagName.toLowerCase()} "${h.textContent.trim().slice(0, 30)}"`;
      if (!h.closest('[data-case]')) out.push(`UNEXPECTED — ${what}`);
      else if (!h.closest('[data-expect="ok"]') && !h.matches('[data-expect="flag"]')) extra.push(`${name(h)}: ${what}`);
    }
    return { problems: out, extra, bugs: bugs.length, oks: oks.length };
  });
  await ctx.close();
  return res;
}

/** The views behind a click on the page: [{ name, open() }]; each starts from the page's own state. */
async function clickStates(page) {
  return page.evaluate(() => {
    const out = [];
    // An event's views (Scores, Participants, Vaults, Hits) switch by click, not URL.
    const views = [...document.querySelectorAll('[data-ev-view]')];
    const active = views.find((b) => b.getAttribute('aria-pressed') === 'true')?.dataset.evView;
    for (const v of new Set(views.map((b) => b.dataset.evView))) if (v !== active) out.push({ name: `view:${v}`, sel: `[data-ev-view="${v}"]`, restore: active ? `[data-ev-view="${active}"]` : null });
    // A member's profile: each sheet behind More.
    for (const k of new Set([...document.querySelectorAll('.mp-more-btn[data-sheet-open]')].map((b) => b.dataset.sheetOpen))) {
      out.push({ name: `sheet:${k}`, sel: `.mp-more-btn[data-sheet-open="${k}"]`, restore: '.mp-sheet-host:not([hidden]) [data-sheet-close]' });
    }
    return out;
  });
}

const click = (page, sel) => page.evaluate((s) => { document.querySelectorAll(s).forEach((b, i) => { if (i === 0) b.click(); }); }, sel);
const closeSheets = (page) => page.evaluate(() => document.querySelectorAll('.mp-sheet-host:not([hidden]) [data-sheet-close]').forEach((b) => b.click()));

async function openAndMeasure(page) {
  await page.evaluate(() => document.querySelectorAll('details:not([open])').forEach((d) => { d.open = true; }));
  await page.waitForTimeout(800);
  return page.evaluate(measure);
}

/** A shot of the finding's panel around it, the element outlined. */
async function crop(page, id, file) {
  const clip = await page.evaluate((fid) => {
    const el = document.querySelector(`[data-pad-flag="${fid}"]`);
    const panel = document.querySelector(`[data-pad-panel~="${fid}"]`) || el?.parentElement;
    if (!el || !panel) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    el.style.setProperty('outline', '2px solid #ff2d55', 'important');
    el.style.setProperty('outline-offset', '1px', 'important');
    const e = el.getBoundingClientRect();
    const p = panel.getBoundingClientRect();
    const M = 16;
    const x0 = Math.max(0, Math.min(p.left, e.left) - M);
    const x1 = Math.min(innerWidth, Math.max(p.right, e.right) + M);
    const y0 = Math.max(0, Math.max(Math.min(p.top, e.top), e.top - 160) - M);
    const y1 = Math.min(innerHeight, Math.min(Math.max(p.bottom, e.bottom), e.bottom + 160) + M);
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }, id);
  if (clip && clip.width > 4 && clip.height > 4) await page.screenshot({ path: file, clip });
  await page.evaluate((fid) => {
    const el = document.querySelector(`[data-pad-flag="${fid}"]`);
    if (el) { el.style.removeProperty('outline'); el.style.removeProperty('outline-offset'); }
  }, id);
  return clip ? file : null;
}

(async () => {
  const browser = await launch();
  const t = await selfTest(browser);
  if (t.problems.length) {
    console.log(`SELF-TEST FAILED (padding-fixture.html) — a rule misbehaves, so this run would hide bugs or cry wolf:`);
    for (const p of t.problems) console.log(`   ${p}`);
    await browser.close();
    process.exit(1);
  }
  console.log(`self-test ok: ${t.bugs} real bugs reported, ${t.oks} false-positive cases quiet`);
  for (const x of t.extra) console.log(`   (also reported in a bug's case: ${x})`);
  if (SELF_TEST_ONLY) { await browser.close(); return; }

  const info = runInfo();
  console.log(dataNote(info));
  const server = await ensureServer();
  const PAGE_KEYS = positional[0] ? positional[0].split(',') : allPageKeys(info).filter((k) => k !== 'login');
  const VPS = positional[1] ? positional[1].split(',') : Object.keys(VIEWPORTS);
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of fs.readdirSync(outDir)) if (f.endsWith('.png')) fs.rmSync(path.join(outDir, f));

  const results = {};
  try {
    for (const vpName of VPS) {
      const ctx = await newContext(browser, 'en', vpName);
      const page = await ctx.newPage();
      for (const key of PAGE_KEYS) {
        const id = `${vpName}/${key}`;
        const seen = new Map();
        const keep = async (list, state) => {
          for (const f of list) {
            const prev = seen.get(f.key);
            if (prev) { prev.count += f.count; continue; }
            const shot = await crop(page, f.id, path.join(outDir, `${vpName}-${key}${state ? '-' + state.replace(/[^a-z0-9]+/gi, '_') : ''}-${seen.size + 1}.png`));
            seen.set(f.key, { ...f, state, shot });
          }
        };
        try {
          await page.goto(BASE + pageUrl(key, info), { waitUntil: 'networkidle', timeout: 30000 });
          await settle(page);
          await closeSheets(page);
          await keep(await openAndMeasure(page), '');
          for (const s of await clickStates(page)) {
            await closeSheets(page);
            await click(page, s.sel);
            await page.waitForLoadState('networkidle').catch(() => {});
            await page.waitForTimeout(1200);
            await keep(await openAndMeasure(page), s.name);
            if (s.restore) await click(page, s.restore);
          }
          await closeSheets(page);
          results[id] = [...seen.values()];
        } catch (err) {
          results[id] = { error: String(err) };
        }
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
    await server.stop();
  }

  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 1));
  let n = 0;
  for (const [id, list] of Object.entries(results)) {
    if (list.error) { console.log(`ERR ${id}: ${list.error.slice(0, 160)}`); continue; }
    if (!list.length) continue;
    console.log(`${id}:`);
    for (const f of list) {
      n++;
      console.log(`   ${f.kind.padEnd(7)} ${f.key}${f.count > 1 ? ` ×${f.count}` : ''}  (${f.edges}px)  "${f.text}"${f.state ? `  @${f.state}` : ''}`);
      if (f.note) console.log(`           ↳ ${f.note}`);
      if (f.shot) console.log(`           ${f.shot.replace(/\\/g, '/')}`);
    }
  }
  console.log(`${Object.keys(results).length} page loads, ${n} finding(s). Read each shot: the outlined element is the one reported.`);
})().catch((e) => { console.error(e); process.exit(1); });
