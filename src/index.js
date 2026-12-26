import { isValidTelegramSecret, parseTelegramCommand } from './security.js';
import { recordUpdateOnce, releaseUpdate, upsertUser } from './db.js';
import { sendTelegramMessage } from './telegram.js';

const MENU = {
  keyboard: [[{ text: '📡 وضعیت سامانه' }, { text: '🆘 راهنما' }]],
  resize_keyboard: true,
  is_persistent: true,
};
const MAX_WEBHOOK_BODY_BYTES = 64 * 1024;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function readTelegramUpdate(request) {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') return { error: 'unsupported_media_type' };
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_WEBHOOK_BODY_BYTES)) {
    return { error: Number(contentLength) > MAX_WEBHOOK_BODY_BYTES ? 'payload_too_large' : 'invalid_content_length' };
  }

  const reader = request.body?.getReader();
  if (!reader) return { error: 'invalid_json' };
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_WEBHOOK_BODY_BYTES) {
        await reader.cancel();
        return { error: 'payload_too_large' };
      }
      chunks.push(value);
    }
    if (totalBytes === 0) return { error: 'invalid_json' };
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { update: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) };
  } catch {
    return { error: 'invalid_json' };
  } finally {
    reader.releaseLock();
  }
}

async function handleCommand(update, env) {
  const message = update?.message;
  const chatId = message?.chat?.id;
  const telegramUserId = message?.from?.id;
  if (chatId == null || telegramUserId == null || typeof message?.text !== 'string') return;

  await upsertUser(env.DB, {
    telegramUserId: String(telegramUserId),
    chatId: String(chatId),
    username: typeof message.from.username === 'string' ? message.from.username.slice(0, 64) : null,
    firstName: typeof message.from.first_name === 'string' ? message.from.first_name.slice(0, 128) : null,
  });

  const command = parseTelegramCommand(message.text);
  let text;
  switch (command) {
    case 'start':
      text = 'به ADNANI FUTURES AI خوش آمدید. این سامانه پژوهشی است و معاملهٔ واقعی انجام نمی‌دهد. از دکمه‌های زیر استفاده کنید.';
      break;
    case 'help':
      text = 'دستورهای در دسترس: /start، /help، /status. اسکن بازار و تولید سیگنال تا زمان اتصال و اعتبارسنجی منبع داده فعال نیست.';
      break;
    case 'status':
      text = await statusMessage(env);
      break;
    default:
      text = 'این قابلیت هنوز پیاده‌سازی و اعتبارسنجی نشده است. برای راهنما /help را بفرستید.';
  }
  await sendTelegramMessage(env, chatId, text, MENU);
}

async function statusMessage(env) {
  let database = 'در دسترس نیست';
  try {
    await env.DB.prepare('SELECT 1 AS ok').first();
    database = 'متصل';
  } catch {
    // Do not expose internal error details to Telegram users.
  }
  return `وضعیت سامانه: ربات دریافت webhook را انجام می‌دهد. پایگاه داده: ${database}. موتور بازار/سیگنال: غیرفعال تا زمان پیاده‌سازی و آزمون.`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      try {
        await env.DB.prepare('SELECT 1 AS ok').first();
        return json({ status: 'ok', database: 'reachable', signals: 'not_configured' });
      } catch {
        return json({ status: 'degraded', database: 'unreachable', signals: 'not_configured' }, 503);
      }
    }
    if (request.method !== 'POST' || url.pathname !== '/telegram/webhook') {
      return json({ error: 'not_found' }, 404);
    }
    if (!env.TELEGRAM_WEBHOOK_SECRET || !env.TELEGRAM_BOT_TOKEN || !env.DB) {
      return json({ error: 'service_not_configured' }, 503);
    }
    if (!isValidTelegramSecret(request.headers.get('x-telegram-bot-api-secret-token'), env.TELEGRAM_WEBHOOK_SECRET)) {
      return json({ error: 'unauthorized' }, 401);
    }

    const parsed = await readTelegramUpdate(request);
    if (parsed.error) {
      const status = parsed.error === 'payload_too_large' ? 413 : parsed.error === 'unsupported_media_type' ? 415 : 400;
      return json({ error: parsed.error }, status);
    }
    const update = parsed.update;
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0) {
      return json({ error: 'invalid_update' }, 400);
    }

    let firstDelivery = false;
    try {
      firstDelivery = await recordUpdateOnce(env.DB, update.update_id);
      if (!firstDelivery) return json({ ok: true, duplicate: true });
      await handleCommand(update, env);
      return json({ ok: true, duplicate: false });
    } catch {
      if (firstDelivery) {
        try { await releaseUpdate(env.DB, update.update_id); } catch { /* preserve safe generic error */ }
      }
      return json({ error: 'temporary_failure' }, 500);
    }
  },
};
