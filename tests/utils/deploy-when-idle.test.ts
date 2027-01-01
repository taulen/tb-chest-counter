/**
 * scripts/deploy-when-idle.mjs decides when prod may be redeployed. A wrong
 * "yes" restarts the container mid-scan and loses the cycle (Nov 13 2026), so
 * the verdict is pinned here: it must fail closed on anything it can't read.
 */
import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
// Plain ESM; main() only runs when the script is executed directly.
import { deployVerdict, fingerprintFromHashes, NEXT_SCAN_MARGIN_MS } from '../../scripts/deploy-when-idle.mjs';

const NOW = Date.UTC(2026, 10, 13, 23, 0, 0);
const health = (scanner: unknown) => ({ ok: true, builtAt: 'x', fingerprint: 'y', scanner });

describe('deployVerdict', () => {
  it('says go only when idle and the next cycle is well off', () => {
    expect(deployVerdict(health({ busy: false, nextScanAt: NOW + 60 * 60_000 }), NOW).ok).toBe(true);
    expect(deployVerdict(health({ busy: false, nextScanAt: null }), NOW).ok).toBe(true);
  });

  it('waits while a scan cycle runs, including the gap between two clans', () => {
    // The loop reports busy for the whole cycle; that gap is where the
    // Nov 13 deploy landed.
    const v = deployVerdict(health({ busy: true, nextScanAt: null }), NOW);
    expect(v).toMatchObject({ ok: false, final: false });
  });

  it('waits when the next cycle would start during the rebuild', () => {
    const soon = deployVerdict(health({ busy: false, nextScanAt: NOW + NEXT_SCAN_MARGIN_MS - 1000 }), NOW);
    expect(soon).toMatchObject({ ok: false, final: false });
    const overdue = deployVerdict(health({ busy: false, nextScanAt: NOW - 1000 }), NOW);
    expect(overdue.ok).toBe(false);
  });

  it('waits while the login bridge is open, though it leaves the scanner idle', () => {
    // Jan 1 2027: a deploy killed a bridge opened 44 s earlier.
    const idle = health({ busy: false, nextScanAt: NOW + 60 * 60_000 });
    expect(deployVerdict({ ...idle, bridgeOpen: true }, NOW)).toMatchObject({ ok: false, final: false, reason: 'the login bridge is open' });
    expect(deployVerdict({ ...idle, bridgeOpen: false }, NOW).ok).toBe(true);
    // An older build doesn't report it: the verdict says so.
    expect(deployVerdict(idle, NOW).reason).toContain("doesn't say whether the login bridge is open");
  });

  it('refuses for good when prod does not report scanner state', () => {
    for (const body of [null, undefined, 'oops', { ok: true }, health(null), health({ nextScanAt: null }), health({ busy: 'no' })]) {
      expect(deployVerdict(body, NOW), JSON.stringify(body)).toMatchObject({ ok: false, final: true });
    }
  });
});

/**
 * The site's build id is the Dockerfile's hash of the shipped code, not a git
 * commit; the script names the commit by recomputing it (308bfe6 = 8a195e6 on
 * Dec 21 2026). The digest below is the Dockerfile's own pipeline run on these
 * files — `find dist src/web/public -type f \( -name '*.js' -o -name '*.json'
 * -o -name '*.html' -o -name '*.css' \) | LC_ALL=C sort | xargs sha256sum -t |
 * sha256sum | cut -c1-7` (-t: Linux's "hash  path" lines in Git Bash).
 */
describe('fingerprintFromHashes', () => {
  const FILES: Record<string, string> = {
    'dist/a.js': 'export const a = 1;\n',
    'dist/a-b.js': 'b\n', // '-' < '.' < '/' bytewise
    'dist/a/x.js': 'x\r\n', // hashed as stored, CR and all
    'dist/data.json': '{"k":1}',
    'dist/notes.md': 'not hashed',
    'dist/index.js.map': 'not hashed',
    'src/web/public/index.html': '<!doctype html>\n',
    'src/web/public/style.css': 'body{}\n',
    'src/web/public/Z.js': 'upper\n', // the image's POSIX sort: 'Z' before 'i'
    'src/web/public/img/logo.png': 'png',
  };
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const entries = Object.entries(FILES).map(([p, body]): [string, string] => [p, sha(body)]);

  it('matches the Dockerfile pipeline, whatever order the files come in', () => {
    expect(fingerprintFromHashes(entries)).toBe('a41ff41');
    expect(fingerprintFromHashes([...entries].reverse())).toBe('a41ff41');
  });

  it('changes with any shipped file, never with one find skips', () => {
    const edit = (p: string): Array<[string, string]> => entries.map(([q, h]) => [q, q === p ? sha('changed') : h]);
    expect(fingerprintFromHashes(edit('src/web/public/style.css'))).not.toBe('a41ff41');
    expect(fingerprintFromHashes(edit('dist/notes.md'))).toBe('a41ff41');
    expect(fingerprintFromHashes(edit('src/web/public/img/logo.png'))).toBe('a41ff41');
  });
});
