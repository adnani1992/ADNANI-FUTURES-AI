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

export function parseTelegramCommand(text) {
  if (typeof text !== 'string') return '';
  const normalized = text.trim();
  if (normalized === '📡 وضعیت سامانه' || normalized === 'وضعیت') return 'status';
  if (normalized === '🆘 راهنما' || normalized === 'راهنما') return 'help';
  const first = normalized.split(/\s+/, 1)[0].toLowerCase();
  const match = first.match(/^\/?([a-z0-9_]{1,32})(?:@[a-z0-9_]{1,32})?$/i);
  return match?.[1] ?? '';
}
