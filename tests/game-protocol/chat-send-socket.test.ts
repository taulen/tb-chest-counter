/**
 * The chat transport (game-protocol/chat-send.ts createSocketSender) against a
 * local socket server: a connection that falls before the MESG went out is
 * reconnected ONCE and the message sent; one that falls after the MESG is
 * never sent again (unknown); a refusal is never retried; and a drop says
 * where the connection was (close code, login, frames) — the clue the Dec 12
 * 2026 "chat socket closed" alerts lacked.
 */
import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';

vi.mock('../../src/utils/logger.js', () => {
  const l = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {}, child: () => l };
  return { childLogger: () => l, getLogger: () => l, createLogger: () => l };
});

import { createSocketSender } from '../../src/game-protocol/chat-send.js';

type Body = { req_id?: string; message?: string };
interface Script {
  onConnect: (sock: WebSocket, n: number) => void;
  onMesg?: (sock: WebSocket, n: number, body: Body) => void;
}

let wss: WebSocketServer | null = null;
afterEach(async () => {
  if (!wss) return;
  for (const c of wss.clients) c.terminate();
  await new Promise((r) => wss!.close(r));
  wss = null;
});

async function serve(script: Script) {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss!.once('listening', r));
  const port = (wss.address() as AddressInfo).port;
  const seen = { connections: 0, mesgs: [] as Body[] };
  wss.on('connection', (sock) => {
    const n = ++seen.connections;
    sock.on('message', (raw) => {
      const frame = raw.toString();
      if (!frame.startsWith('MESG')) return;
      const body = JSON.parse(frame.slice(4)) as Body;
      seen.mesgs.push(body);
      script.onMesg?.(sock, n, body);
    });
    script.onConnect(sock, n);
  });
  const send = createSocketSender({
    connect: () => new WebSocket(`ws://127.0.0.1:${port}`),
    pauseMs: () => 50,
    reconnectDelayMs: () => 0,
    lingerMs: () => 0,
  });
  return { seen, send: () => send({ userId: 'tb:1', token: 'a'.repeat(40), channelUrl: 'sendbird_group_channel_9', text: 'hello' }) };
}

const login = (sock: WebSocket) => sock.send('LOGI{"key":"session-key"}');
const echo = (sock: WebSocket, body: Body, id = 42) => sock.send(`MESG${JSON.stringify({ req_id: body.req_id, msg_id: id, message: body.message })}`);

describe('chat transport — a connection that falls', () => {
  it('before the message went out: reconnects once and sends', async () => {
    const { seen, send } = await serve({
      onConnect: (sock, n) => {
        login(sock);
        if (n === 1) sock.close(1001, 'going away');
      },
      onMesg: (sock, _n, body) => echo(sock, body),
    });
    expect(await send()).toEqual({ status: 'sent', messageId: 42 });
    expect(seen.connections).toBe(2);
    expect(seen.mesgs).toHaveLength(1);
  });

  it('before the login answered: reconnects too', async () => {
    const { seen, send } = await serve({
      onConnect: (sock, n) => {
        if (n === 1) return sock.close(1011, '');
        login(sock);
      },
      onMesg: (sock, _n, body) => echo(sock, body, 7),
    });
    expect(await send()).toEqual({ status: 'sent', messageId: 7 });
    expect(seen.connections).toBe(2);
  });

  it('twice: refused as dropped, nothing sent, and the error says where each connection was', async () => {
    const { seen, send } = await serve({
      onConnect: (sock, n) => {
        if (n === 1) {
          login(sock);
          sock.close(1001, 'going away');
        } else {
          sock.close(4000, '');
        }
      },
    });
    const out = await send();
    expect(out.status).toBe('refused');
    expect(out.status === 'refused' && out.dropped).toBe(true);
    const error = out.status === 'refused' ? out.error : '';
    expect(error).toMatch(/code 4000; no login answer, [\d.]+ s after connecting; no frames/);
    expect(error).toMatch(/and before that chat socket closed \(code 1001 "going away"; [\d.]+ s after the login; frames LOGI\)/);
    expect(seen.connections).toBe(2);
    expect(seen.mesgs).toEqual([]);
  });
});

describe('chat transport — never sends twice, never retries a refusal', () => {
  it('a connection that falls AFTER the message went out is unknown, never reconnected', async () => {
    const { seen, send } = await serve({
      onConnect: login,
      onMesg: (sock) => sock.close(1001, 'going away'),
    });
    expect((await send()).status).toBe('unknown');
    expect(seen.connections).toBe(1);
    expect(seen.mesgs).toHaveLength(1);
  });

  it('the chat refusing the message (EROR) is not retried', async () => {
    const { seen, send } = await serve({
      onConnect: login,
      onMesg: (sock, _n, body) => sock.send(`EROR${JSON.stringify({ req_id: body.req_id, code: 900041, message: 'You are muted.' })}`),
    });
    const out = await send();
    expect(out).toMatchObject({ status: 'refused', error: 'chat refused the message: You are muted.' });
    expect(out.status === 'refused' && out.dropped).toBeFalsy();
    expect(seen.connections).toBe(1);
  });

  it('a refused login is not retried', async () => {
    const { seen, send } = await serve({ onConnect: (sock) => sock.send('LOGI{"error":true,"message":"Invalid token"}') });
    expect(await send()).toMatchObject({ status: 'refused', error: 'chat login refused: Invalid token' });
    expect(seen.connections).toBe(1);
    expect(seen.mesgs).toEqual([]);
  });
});
