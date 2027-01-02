"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sessionInRequest = sessionInRequest;
exports.watchGameSession = watchGameSession;
const codec_js_1 = require("../../game-protocol/codec.js");
const game_url_js_1 = require("../../config/game-url.js");
/** The session in one game request ([type, seq, [[player], session], '', token]), or null: the login, or not a game frame. Pure. */
function sessionInRequest(rawUrl, body) {
    let url;
    try {
        url = new URL(rawUrl);
    }
    catch {
        return null;
    }
    const realm = url.pathname.match(/^\/rubens-realm(\d+)\/?$/);
    if (!realm || url.protocol !== 'https:' || !(0, game_url_js_1.isTotalBattleHost)(url.hostname))
        return null;
    let heads;
    try {
        heads = (0, codec_js_1.messages)((0, codec_js_1.decodeFrames)(body)).map((m) => m.head);
    }
    catch {
        return null;
    }
    for (const head of heads) {
        if (!Array.isArray(head))
            continue;
        const who = head[2];
        if (!Array.isArray(who) || !Array.isArray(who[0]))
            continue;
        const playerId = who[0][0];
        const session = who[1];
        const accessToken = head[4];
        if (typeof playerId !== 'number' || !session || typeof accessToken !== 'string' || !accessToken)
            continue;
        return { url: url.href, realmId: Number(realm[1]), playerId, session, accessToken };
    }
    return null;
}
/**
 * Hear the session of every game request the page makes. CDP's Fetch domain,
 * not Playwright's route(): that one turns the HTTP cache off (nav-guard.ts),
 * and without interception the browser leaves out a body sent as a Blob,
 * which is how the game sends them. Every request goes on at once, before it
 * is looked at. `cdp` is a session of its own that lives as long as the page.
 */
async function watchGameSession(cdp, onSession) {
    cdp.on('Fetch.requestPaused', (event) => {
        void cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => { });
        try {
            const { request } = event;
            if (request.method !== 'POST')
                return;
            const entries = request.postDataEntries ?? [];
            const body = Buffer.concat(entries.map((e) => Buffer.from(e.bytes ?? '', 'base64')));
            const found = body.length ? sessionInRequest(request.url, body) : null;
            if (found)
                onSession(found);
        }
        catch {
            // Never the page's problem: its request is already on its way.
        }
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/rubens-realm*', requestStage: 'Request' }] });
}
//# sourceMappingURL=game-session.js.map