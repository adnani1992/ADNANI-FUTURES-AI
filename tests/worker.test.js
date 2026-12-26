import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { isValidTelegramSecret, parseTelegramCommand } from '../src/security.js';

class FakeDB {
  constructor() { this.updates = new Set(); this.users = new Map(); }
  prepare(sql) {
    const db = this;
    let values = [];
    const q = {
      bind(...args) { values = args; return q; },
      async first() { return { ok: 1 }; },
      async run() {
        if (sql.startsWith('INSERT OR IGNORE INTO telegram_updates')) {
          const id = values[0];
          if (db.updates.has(id)) return { meta: { changes: 0 } };
          db.updates.add(id); return { meta: { changes: 1 } };
        }
        if (sql.startsWith('DELETE FROM telegram_updates')) {
          db.updates.delete(values[0]); return { meta: { changes: 1 } };
        }
        if (sql.includes('INSERT INTO users')) {
          db.users.set(values[0], values); return { meta: { changes: 1 } };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      },
    };
    return q;
  }
}

const env = () => ({ DB: new FakeDB(), TELEGRAM_WEBHOOK_SECRET: 'test-secret', TELEGRAM_BOT_TOKEN: 'test-token' });

test('constant-time secret helper accepts only exact non-empty matches', () => {
  assert.equal(isValidTelegramSecret('abc', 'abc'), true);
  assert.equal(isValidTelegramSecret('abd', 'abc'), false);
  assert.equal(isValidTelegramSecret('', ''), false);
  assert.equal(isValidTelegramSecret(null, 'abc'), false);
});

test('command parser accepts bot suffix and rejects malformed input', () => {
  assert.equal(parseTelegramCommand('/start@MyBot'), 'start');
  assert.equal(parseTelegramCommand(' /STATUS '), 'status');
  assert.equal(parseTelegramCommand('📡 وضعیت سامانه'), 'status');
  assert.equal(parseTelegramCommand('🆘 راهنما'), 'help');
  assert.equal(parseTelegramCommand('/do-this'), '');
  assert.equal(parseTelegramCommand(null), '');
});

test('health route reports database reachable and signals not configured', async () => {
  const response = await worker.fetch(new Request('https://worker.test/health'), env());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', database: 'reachable', signals: 'not_configured' });
});

test('webhook rejects requests with the wrong secret', async () => {
  const e = env();
  const response = await worker.fetch(new Request('https://worker.test/telegram/webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'wrong' },
    body: JSON.stringify({ update_id: 1 }),
  }), e);
  assert.equal(response.status, 401);
  assert.equal(e.DB.updates.size, 0);
});

test('webhook rejects unsupported content types before reading the payload', async () => {
  const response = await worker.fetch(new Request('https://worker.test/telegram/webhook', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'test-secret' }, body: 'not-json',
  }), env());
  assert.equal(response.status, 415);
  assert.deepEqual(await response.json(), { error: 'unsupported_media_type' });
});

test('webhook rejects malformed and oversized JSON payloads', async () => {
  const makeRequest = (body) => new Request('https://worker.test/telegram/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'test-secret' },
    body,
  });
  const malformed = await worker.fetch(makeRequest('{'), env());
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'invalid_json' });

  const oversized = await worker.fetch(makeRequest(JSON.stringify({ update_id: 1, padding: 'x'.repeat(64 * 1024) })), env());
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: 'payload_too_large' });
});

test('webhook records a valid update once and suppresses duplicate delivery', async () => {
  const e = env();
  const originalFetch = globalThis.fetch;
  let sends = 0;
  globalThis.fetch = async () => { sends += 1; return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }); };
  try {
    const makeRequest = () => new Request('https://worker.test/telegram/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'test-secret' },
      body: JSON.stringify({ update_id: 23, message: { text: '/start', chat: { id: 99 }, from: { id: 99, first_name: 'Test' } } }),
    });
    const first = await worker.fetch(makeRequest(), e);
    const second = await worker.fetch(makeRequest(), e);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true, duplicate: false });
    assert.deepEqual(await second.json(), { ok: true, duplicate: true });
    assert.equal(sends, 1);
    assert.equal(e.DB.users.size, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('menu actions do not fabricate scan results or performance statistics', async () => {
  const e = env();
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, options) => {
    sent.push(JSON.parse(options.body).text);
    return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
  };
  try {
    for (const [updateId, text] of [[31, '🔍 شروع اسکن'], [32, '📈 عملکرد']]) {
      const response = await worker.fetch(new Request('https://worker.test/telegram/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'test-secret' },
        body: JSON.stringify({ update_id: updateId, message: { text, chat: { id: 99 }, from: { id: 99 } } }),
      }), e);
      assert.equal(response.status, 200);
    }
    assert.equal(sent.length, 2);
    assert.match(sent[0], /اسکن بازار هنوز فعال نیست/);
    assert.match(sent[1], /بک‌تست روی دادهٔ تاریخی تأییدشده اجرا نشده/);
    assert.match(sent[1], /در Cloudflare اعمال نشده/);
    assert.doesNotMatch(sent.join('\n'), /نرخ برد\s*[:=]\s*\d/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
