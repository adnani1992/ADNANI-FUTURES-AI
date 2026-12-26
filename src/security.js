export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const left = enc.encode(a);
  const right = enc.encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

export function isValidTelegramSecret(header, expected) {
  if (!header || !expected) return false;
  return safeEqual(header, expected);
}

const MENU_COMMANDS = Object.freeze({
  '📡 وضعیت سامانه': 'status',
  '🔍 شروع اسکن': 'scan',
  '📊 سیگنال‌ها': 'signals',
  '👁 در حال رصد': 'watch',
  '📜 تاریخچه': 'history',
  '📈 عملکرد': 'performance',
  '🧠 تحلیلگر AI': 'ai',
  '⚙️ تنظیمات': 'settings',
  '💎 اشتراک': 'subscription',
  '🆘 راهنما': 'help',
});

export function parseTelegramCommand(text) {
  if (typeof text !== 'string') return '';
  const normalized = text.trim();
  if (MENU_COMMANDS[normalized]) return MENU_COMMANDS[normalized];
  if (normalized === 'وضعیت') return 'status';
  if (normalized === 'راهنما') return 'help';
  const first = normalized.split(/\s+/, 1)[0].toLowerCase();
  const match = first.match(/^\/?([a-z0-9_]{1,32})(?:@[a-z0-9_]{1,32})?$/i);
  return match?.[1] ?? '';
}
