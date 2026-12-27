// Which page load gets the last word in #content.
//
// The router starts a load per navigation and aborts the one before it, but a
// page that catches its own fetch errors (the Events page catches every one)
// never throws that abort: it finishes anyway and writes a stale page. The
// router used to answer every such stale finish with a fresh load of the
// current page — which aborted the load still running, which then finished
// stale too and started another, and so on. Two overlapping loads on the
// Events page (Dec 27 2026: a slow first load and a click) became an endless
// chain: the page flickered between "Loading…" and its table, each round
// re-sending the page's dozen reads, until the /api limit (600 a minute)
// refused every request the browser made — the sign-in included.
//
// The rule: a stale finish redraws only when the newest load has already
// written its page (the stale write just replaced it). While the newest load
// is still running it will write over the stale page itself, so nothing is
// started. A redraw is itself the newest load, so it can never set off
// another: at most one per stale finish, and only one while it runs.

/**
 * @returns {{
 *   begin(): number,
 *   end(token: number): 'current' | 'redraw' | 'superseded',
 *   fail(token: number): void,
 *   isLatest(token: number): boolean,
 * }}
 */
export function createPageLoads() {
  let latest = 0;    // the newest load started
  let settled = 0;   // the newest load that has finished or failed

  return {
    /** A load starts: its token. */
    begin() {
      latest += 1;
      return latest;
    },
    /**
     * A load has written its page. `current`: it is the newest, carry on.
     * `redraw`: a newer load already wrote its page and this stale one wrote
     * over it, so load the current page again. `superseded`: the newer load
     * is still running and will write over this one; do nothing.
     */
    end(token) {
      if (token === latest) {
        settled = token;
        return 'current';
      }
      return settled === latest ? 'redraw' : 'superseded';
    },
    /** A load threw instead of writing a page. */
    fail(token) {
      if (token === latest) settled = token;
    },
    isLatest(token) {
      return token === latest;
    },
  };
}
