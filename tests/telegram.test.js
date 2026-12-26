import test from 'node:test';
import assert from 'node:assert/strict';
import { MAIN_MENU, renderSignalCandidate } from '../src/telegram.js';
import { parseTelegramCommand } from '../src/security.js';

const labels = [
  ['📡 وضعیت سامانه', 'status'],
  ['🔍 شروع اسکن', 'scan'],
  ['📊 سیگنال‌ها', 'signals'],
  ['👁 در حال رصد', 'watch'],
  ['📜 تاریخچه', 'history'],
  ['📈 عملکرد', 'performance'],
  ['🧠 تحلیلگر AI', 'ai'],
  ['⚙️ تنظیمات', 'settings'],
  ['💎 اشتراک', 'subscription'],
  ['🆘 راهنما', 'help'],
];

test('every Persian menu button maps to an explicit command', () => {
  for (const [label, command] of labels) assert.equal(parseTelegramCommand(label), command);
  const visibleLabels = MAIN_MENU.keyboard.flat().map((button) => button.text);
  assert.deepEqual(visibleLabels, labels.map(([label]) => label));
  assert.equal(MAIN_MENU.is_persistent, true);
});

test('candidate output is explicitly WATCH, non-calibrated, and research-only', () => {
  const output = renderSignalCandidate({
    status: 'WATCH',
    direction: 'LONG',
    symbol: 'BTC-USDT',
    timeframe: '15m',
    entry: 65000,
    stopLoss: 64000,
    tp1: 66000,
    tp2: 67000,
    tp3: 68000,
    grossRiskRewardToTP3: 3,
    netRiskRewardToTP3: 2.75,
    higherTimeframeBias: { '4h': 'LONG', '1h': 'LONG' },
  });
  assert.match(output, /WATCH/);
  assert.match(output, /کالیبره‌نشده/);
  assert.match(output, /سفارش واقعی ارسال نمی‌شود/);
  assert.match(output, /تضمین سود نیست/);
  assert.match(output, /بر اساس هزینهٔ فرض‌شده/);
});

test('candidate renderer refuses non-WATCH or invalid price input', () => {
  assert.throws(() => renderSignalCandidate({ status: 'ACTIVE', direction: 'LONG' }), /unsupported_signal_message/);
  assert.throws(() => renderSignalCandidate({
    status: 'WATCH', direction: 'LONG', symbol: 'BTC-USDT', timeframe: '15m',
    entry: NaN, stopLoss: 1, tp1: 2, tp2: 3, tp3: 4, grossRiskRewardToTP3: 2,
  }), /invalid_signal_price/);
});
