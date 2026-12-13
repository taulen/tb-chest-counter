"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SETUP_MODE_ASSETS = void 0;
/**
 * The static files the setup wizard (/setup) is allowed to fetch before the
 * operator has an account. (Normal mode no longer needs a list like this: it
 * serves every static file publicly — see ./frontend-assets.ts.)
 *
 * In setup mode the app serves these explicitly; everything else under
 * src/web/public sits behind requireAuth, whose rejection is a redirect. For a
 * stylesheet that degrades the page; for an ES module it *kills* it — one
 * failed import aborts the whole module graph, so setup.js never runs at all.
 *
 * That is not hypothetical. `lib/login-bridge.js` gained an import of
 * `lib/wheel.js` and nothing connected that to this list, so on a real first
 * run the wizard rendered but was inert: the theme buttons did nothing, the
 * defaults never populated, and the submit handler was never bound — a page
 * that looks finished and answers no clicks. The authenticated app loads the
 * same file happily, so only a first-run operator ever sees it.
 *
 * tests/config/setup-mode-assets.test.ts walks the real import graph from
 * setup.js and fails the build when it outgrows this list.
 *
 * Paths are relative to src/web/public and use forward slashes.
 */
exports.SETUP_MODE_ASSETS = [
    // Entry point + the two stylesheets it loads (base.css first: it carries the
    // token system the wizard's own styles reference).
    'setup.js',
    'setup.css',
    'base.css',
    // Transitive imports of setup.js. login-bridge.js is the embedded Total
    // Battle sign-in; theme.js is the picker in the card's top-right; wheel.js
    // is the bridge's scroll normaliser.
    'lib/api.js',
    'lib/state.js',
    // state.js validates week shapes with it.
    'lib/week-shape.js',
    'lib/ui.js',
    'lib/login-bridge.js',
    'lib/wheel.js',
    'lib/theme.js',
    // Translations: ui.js imports i18n.js, which loads the visitor's dictionary
    // with a dynamic import() (invisible to the import-graph test, so listed by
    // hand — a missing one only falls back to English, it can't kill the page).
    'lib/i18n.js',
    'lib/i18n/es.js',
    'lib/i18n/fr.js',
    'lib/i18n/ru.js',
    'lib/i18n/de.js',
    // i18n.js imports it for playerName() (how the game spells players' names).
    'lib/name-spelling.js',
    // The tab icon setup.html links, like every other shell.
    'favicon.svg',
];
//# sourceMappingURL=setup-mode-assets.js.map