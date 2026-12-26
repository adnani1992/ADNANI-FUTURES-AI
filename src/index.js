import { isValidTelegramSecret, parseTelegramCommand } from './security.js';
import { recordUpdateOnce, releaseUpdate, upsertUser } from './db.js';
import { MAIN_MENU, sendTelegramMessage } from './telegram.js';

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
      text = 'به ADNANI FUTURES AI خوش آمدید.\n\nاین سامانه در وضعیت توسعه و اعتبارسنجی است؛ معاملهٔ واقعی ارسال نمی‌کند و سود را تضمین نمی‌کند. برای مشاهدهٔ وضعیت فعلی یا راهنما از منوی زیر استفاده کنید.';
      break;
    case 'help':
      text = 'راهنمای ADNANI FUTURES AI\n\n📡 وضعیت سامانه: بررسی اتصال همین درخواست به Worker و پایگاه داده.\n🔍 اسکن بازار، سیگنال‌ها، رصد و تاریخچه: تا اتصال موتور، ذخیره‌سازی و آزمون end-to-end فعال نیستند.\n📈 عملکرد: کد بک‌تست و دفتر Paper در حال توسعه است؛ تا اجرای تاریخی معتبر و اتصال عملیاتی آن‌ها، آمار عملکرد منتشر نمی‌شود.\n🧠 تحلیلگر AI: در این نسخه فعال نیست؛ Entry/SL/TP را مدل زبانی تعیین نمی‌کند.\n⚙️ تنظیمات و اشتراک: هنوز پیاده‌سازی نشده‌اند.\n\nدستورها: /start، /help، /status. هیچ سفارش واقعی ثبت نمی‌شود.';
      break;
    case 'status':
      text = await statusMessage(env);
      break;
    case 'scan':
      text = '🔍 اسکن بازار هنوز فعال نیست. اتصال Worker به موتور، منبع دادهٔ تأییدشده، زمان‌بندی و ثبت پایدار نتایج کامل نشده است؛ بنابراین هیچ فهرست یا سیگنال ساختگی نمایش داده نمی‌شود.';
      break;
    case 'signals':
    case 'watch':
    case 'history':
      text = '📭 نمایش سیگنال‌ها هنوز فعال نیست. موتور به مسیر پایدار ثبت و بازیابی در D1 متصل نشده؛ بنابراین نبود داده را با «صفر سیگنال» یا نتیجهٔ ساختگی جایگزین نمی‌کنیم.';
      break;
    case 'performance':
      text = '📈 آمار عملکرد در دسترس نیست. کد بک‌تست و دفتر Paper پیاده‌سازی شده‌اند، اما بک‌تست روی دادهٔ تاریخی تأییدشده اجرا نشده و دفتر D1 به Worker/تلگرام وصل یا در Cloudflare اعمال نشده است؛ بنابراین نرخ برد، سود یا دقت منتشر نمی‌شود.';
      break;
    case 'ai':
      text = '🧠 تحلیلگر هوش مصنوعی در این نسخه فعال نیست. هر تحلیل آینده فقط توضیح تکمیلی خواهد بود؛ تعیین Entry، Stop Loss، Take Profit و وضعیت معامله به آن سپرده نمی‌شود.';
      break;
    case 'settings':
      text = '⚙️ تنظیمات شخصی هنوز پیاده‌سازی نشده است. برای ایمنی، هیچ مقدار صرافی یا کلید خصوصی از طریق ربات درخواست نمی‌شود.';
      break;
    case 'subscription':
      text = '💎 مدیریت اشتراک و دسترسی کاربران هنوز پیاده‌سازی نشده است.';
      break;
    default:
      text = 'این قابلیت هنوز پیاده‌سازی و اعتبارسنجی نشده است. برای راهنما /help را بفرستید.';
  }
  await sendTelegramMessage(env, chatId, text, MAIN_MENU);
}

async function statusMessage(env) {
  let database = 'در دسترس نیست';
  try {
    await env.DB.prepare('SELECT 1 AS ok').first();
    database = 'متصل';
  } catch {
    // Do not expose internal error details to Telegram users.
  }
  return `📡 وضعیت سامانه\n\nWebhook: درخواست به Worker رسیده است.\nپایگاه داده: ${database}.\nموتور بازار و اسکن زمان‌بندی‌شده: غیرفعال.\nتولید/ذخیرهٔ سیگنال: غیرفعال.\nمعاملهٔ واقعی: غیرفعال؛ این سامانه سفارش ارسال نمی‌کند.\n\nاین پاسخ فقط وضعیت همین درخواست را نشان می‌دهد و به معنی سلامت عملیاتی end-to-end نیست.`;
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
