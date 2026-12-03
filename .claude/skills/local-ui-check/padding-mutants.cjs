// Proves padding-fixture.html pins every rule of padding-check.cjs: switches
// each rule off in turn (in a scratch copy under <RUN_DIR>/mutants) and expects
// the self-test to fail — by missing a real bug, or by raising a false positive.
// A rule whose removal still passes isn't guarded: add the fixture case that
// fails without it. Run after changing a rule, and add the rule here.
//   node .claude/skills/local-ui-check/padding-mutants.cjs
// "pattern not found" means the rule's code changed: update its line here.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { RUN_DIR } = require('./common.cjs');

const work = path.join(RUN_DIR, 'mutants');
fs.mkdirSync(work, { recursive: true });
for (const f of ['common.cjs', 'padding-fixture.html']) fs.copyFileSync(path.join(__dirname, f), path.join(work, f));
const src = fs.readFileSync(path.join(__dirname, 'padding-check.cjs'), 'utf8').replace(/\r\n/g, '\n');

// [rule, its code, the code without it (, a second code, without it)]
const MUTANTS = [
  ['segmented track exemption', ".ui-subtabs, .invite-segmented'", ".ui-subtabs'"],
  ['pre-wrap measured per word', '/pre-wrap|break-spaces/.test(getComputedStyle(n.parentElement).whiteSpace)', 'false'],
  ['scrolling panel measured by what it scrolls', "if (scrolls(p, 'y')) { F.T -= p.scrollTop; F.B = F.T + p.scrollHeight; }", ''],
  ['sideways panel measured by what it scrolls', "if (scrolls(p, 'x')) { F.L -= p.scrollLeft; F.R = F.L + p.scrollWidth; }", ''],
  ['clipping (line clamp, ellipsis)', 'if (!cx && !cy) continue;', 'continue;'],
  ['borderless button = what it holds', "if (el.tagName !== 'BUTTON' || (drawsBox(el, cs) && !band)) return clipped(r, el.parentElement, p);", 'return clipped(r, el.parentElement, p);'],
  ['picture filling its frame', 'if (MEDIA.test(el.tagName) && Object.values(d).every((v) => v <= 1)) continue;', ''],
  ['past the edge still counts', 'd[side] >= (inCell ? MIN_CELL : min)) continue;', 'd[side] >= (inCell ? MIN_CELL : min) || d[side] <= -2) continue;'],
  ['text spilling out of its own box', "if (out.length && !scrolls(holder, 'x')) report(el, holder, 'spill', 'overflows into', out);", ''],
  ['a plain overflow:hidden does not excuse a cut', "if (!scroller && !clamp && cs.textOverflow !== 'ellipsis') continue;", ''],
  ['own text of an unpadded card body', "if (own && panelEl) checks.push({ kind: 'text', panel: el, box: () => clipped(own, el, el.parentElement) });", ''],
  ['a panel against the panel around it', "if (!cardPart) checks.push({ kind: 'panel', panel: panelOf(el), box: (p) => clipped(r, el.parentElement, p) });", ''],
  ['a band is flush on both sides, not wider', 'Math.abs(d.left) <= PAST && Math.abs(d.right) <= PAST) continue;', 'box.right - box.left >= pw - 2) continue;'],
  ['ellipsis text is measured, not skipped', 'const own = ownText(el);', "if (cs.textOverflow === 'ellipsis') continue;\n    const own = ownText(el);"],
  ['a spill counts only near a visible edge', '&& H.R - seen.right < MIN_X)', ')'],
  ['table text has a floor (not exempt)', 'if (ax[axis] || d[side] >= (inCell ? MIN_CELL : min)) continue;', 'if (ax[axis] || inCell || d[side] >= min) continue;'],
  ['table text has its own, lower floor', 'd[side] >= (inCell ? MIN_CELL : min)', 'd[side] >= min'],
  ['a plain summary draws no edge of its own', "summary.card-header';", "summary';", 'if (own && panelEl)', 'if (own)'],
  ['a band in a sideways-scrolling panel is not excused by the window',
    'Math.abs(d.left) <= PAST && Math.abs(d.right) <= PAST) continue;',
    '((Math.abs(d.left) <= PAST && Math.abs(d.right) <= PAST) || (Math.abs(box.left - innerBox(panel).L) <= PAST && Math.abs(innerBox(panel).R - box.right) <= PAST))) continue;'],
];

let weak = 0;
for (const [name, ...edits] of MUTANTS) {
  const pairs = [];
  for (let i = 0; i < edits.length; i += 2) pairs.push([edits[i], edits[i + 1]]);
  if (pairs.some(([from]) => !src.includes(from))) { console.log(`??      ${name}: pattern not found`); weak++; continue; }
  fs.writeFileSync(path.join(work, 'padding-check.cjs'), pairs.reduce((s, [from, to]) => s.replace(from, to), src));
  let out = '';
  let failed = false;
  try {
    out = execFileSync(process.execPath, [path.join(work, 'padding-check.cjs'), '--self-test'], { cwd: process.cwd(), encoding: 'utf8' });
  } catch (e) {
    failed = true;
    out = String(e.stdout);
  }
  const why = out.split('\n').filter((l) => /MISSED|FALSE|UNEXPECTED/.test(l)).map((l) => l.trim()).slice(0, 2).join(' | ');
  console.log(`${failed ? 'caught ' : 'MISSED '} ${name}${failed ? `  → ${why}` : ''}`);
  if (!failed) weak++;
}
console.log(weak ? `${weak} rule(s) not pinned by the fixture` : `all ${MUTANTS.length} rules are pinned by the fixture`);
process.exit(weak ? 1 : 0);
