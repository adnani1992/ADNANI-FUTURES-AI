export const MAIN_MENU = Object.freeze({
  keyboard: [
    [{ text: '📡 وضعیت سامانه' }, { text: '🔍 شروع اسکن' }],
    [{ text: '📊 سیگنال‌ها' }, { text: '👁 در حال رصد' }],
    [{ text: '📜 تاریخچه' }, { text: '📈 عملکرد' }],
    [{ text: '🧠 تحلیلگر AI' }, { text: '⚙️ تنظیمات' }],
    [{ text: '💎 اشتراک' }, { text: '🆘 راهنما' }],
  ],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: 'یک گزینه را انتخاب کنید',
});

function price(value) {
  if (!Number.isFinite(value) || value <= 0) throw new TypeError('invalid_signal_price');
  return new Intl.NumberFormat('en-US', { maximumSignificantDigits: 12 }).format(value);
}

export function renderSignalCandidate(signal) {
  if (!signal || signal.status !== 'WATCH' || !['LONG', 'SHORT'].includes(signal.direction)) {
    throw new TypeError('unsupported_signal_message');
  }
  if (typeof signal.symbol !== 'string' || !/^[A-Z0-9._-]{1,40}$/.test(signal.symbol)
      || typeof signal.timeframe !== 'string' || signal.timeframe.length > 8
      || !Number.isFinite(signal.grossRiskRewardToTP3) || signal.grossRiskRewardToTP3 <= 0) {
    throw new TypeError('invalid_signal_message_fields');
  }
  const direction = signal.direction === 'LONG' ? '🟢 LONG' : '🔴 SHORT';
  const bias4h = signal.higherTimeframeBias?.['4h'] ?? 'نامشخص';
  const bias1h = signal.higherTimeframeBias?.['1h'] ?? 'نامشخص';
  const netRr = Number.isFinite(signal.netRiskRewardToTP3)
    ? `برآورد خالص تا TP3: ${signal.netRiskRewardToTP3.toFixed(2)}R (بر اساس هزینهٔ فرض‌شده)`
    : 'برآورد خالص R:R: در دسترس نیست';
  return [
    'ADNANI FUTURES AI',
    `🔭 فرصتِ در حال رصد | ${direction} | ${signal.symbol}`,
    `⏱ تایم‌فریم تأیید: ${signal.timeframe}`,
    `Entry مرجع: ${price(signal.entry)}`,
    `Stop Loss: ${price(signal.stopLoss)}`,
    `TP1: ${price(signal.tp1)} | TP2: ${price(signal.tp2)} | TP3: ${price(signal.tp3)}`,
    `R:R ناخالص تا TP3: ${signal.grossRiskRewardToTP3.toFixed(2)}R`,
    netRr,
    `روند تایم‌فریم‌ها: 4H ${bias4h} / 1H ${bias1h}`,
    'توضیح قواعدی: شکستِ کندل بسته‌شدهٔ 15m با هم‌جهتی روند و تأیید حجم.',
    'اعتبارسنجی: پژوهشی و تأییدنشده | Confidence: کالیبره‌نشده',
    'وضعیت: WATCH؛ به معنی ورود قطعی نیست. سفارش واقعی ارسال نمی‌شود.',
    '⚠️ این پیام توصیهٔ مالی یا تضمین سود نیست. پیش از هر تصمیم، ریسک و شرایط بازار را مستقل بررسی کنید.',
  ].join('\n');
}

export async function sendTelegramMessage(env, chatId, text, replyMarkup = MAIN_MENU) {
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, reply_markup: replyMarkup, disable_web_page_preview: true }),
  });
  if (!response.ok) throw new Error('telegram_send_failed');
  const data = await response.json();
  if (!data.ok) throw new Error('telegram_send_failed');
  return data.result;
}
