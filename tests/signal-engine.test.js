import test from 'node:test';
import assert from 'node:assert/strict';
import { generateCandidate, STRATEGY_VERSION } from '../src/signal-engine.js';

const now = 1_800_000_000_000;
const duration = { '4h': 14_400_000, '1h': 3_600_000, '15m': 900_000 };
function series(timeframe, count, builder) {
  const ms = duration[timeframe];
  const lastOpen = Math.floor(now / ms) * ms - ms;
  return Array.from({ length: count }, (_, i) => {
    const openTime = lastOpen - (count - 1 - i) * ms;
    const values = builder(i);
    return { symbol: 'BTC-USDT', timeframe, openTime, closeTime: openTime + ms - 1, ...values, source: 'mock-fixture', quality: 'valid' };
  });
}
const rising = (i) => { const close = 100 + i * 0.5; return { open: close - 0.1, high: close + 0.2, low: close - 0.2, close, volume: 100 }; };
function inputs() {
  const candles4h = series('4h', 30, rising);
  const candles1h = series('1h', 30, rising);
  const candles15m = series('15m', 30, (i) => {
    if (i < 29) { const close = 100 + i * 0.02; return { open: close - 0.02, high: close + 0.05, low: close - 0.05, close, volume: 100 }; }
    const priorHigh = 100 + 28 * 0.02 + 0.05;
    const close = priorHigh + 0.25;
    return { open: close - 0.03, high: close + 0.05, low: close - 0.05, close, volume: 200 };
  });
  return { candles4h, candles1h, candles15m, now, tickSize: 0.01, roundTripCostRate: 0.0005 };
}

test('generates deterministic watch-only candidate from confirmed multi-timeframe breakout', () => {
  const input = inputs();
  const result = generateCandidate(input);
  assert.equal(result.status, 'WATCH');
  assert.equal(result.direction, 'LONG');
  assert.equal(result.strategyVersion, STRATEGY_VERSION);
  assert.equal(result.confidence, 'NOT_CALIBRATED');
  assert.equal(result.execution, 'NO_ORDERS; WATCH_ONLY');
  assert.ok(result.stopLoss < result.entry && result.tp1 > result.entry && result.tp2 > result.tp1 && result.tp3 > result.tp2);
  assert.ok(result.netRiskRewardToTP3 >= 1.5);
  assert.equal(generateCandidate(input).id, result.id);
});

test('generates a directionally consistent SHORT candidate after bearish timeframe alignment', () => {
  const input = inputs();
  const falling = (i) => { const close = 200 - i * 0.5; return { open: close + 0.1, high: close + 0.2, low: close - 0.2, close, volume: 100 }; };
  input.candles4h = series('4h', 30, falling);
  input.candles1h = series('1h', 30, falling);
  input.candles15m = series('15m', 30, (i) => {
    if (i < 29) { const close = 100 - i * 0.02; return { open: close + 0.02, high: close + 0.05, low: close - 0.05, close, volume: 100 }; }
    const priorLow = 100 - 28 * 0.02 - 0.05;
    const close = priorLow - 0.25;
    return { open: close + 0.03, high: close + 0.05, low: close - 0.05, close, volume: 200 };
  });
  const result = generateCandidate(input);
  assert.equal(result.status, 'WATCH');
  assert.equal(result.direction, 'SHORT');
  assert.ok(result.stopLoss > result.entry && result.tp1 < result.entry && result.tp2 < result.tp1 && result.tp3 < result.tp2);
});

test('rejects candidate generation when cost assumption is missing', () => {
  const input = inputs();
  delete input.roundTripCostRate;
  assert.deepEqual(generateCandidate(input), { status: 'REJECTED', reason: 'COST_ASSUMPTION_REQUIRED_OR_INVALID' });
});

test('rejects candidate generation when exchange tick size is missing', () => {
  const input = inputs();
  delete input.tickSize;
  assert.deepEqual(generateCandidate(input), { status: 'REJECTED', reason: 'EXCHANGE_TICK_SIZE_REQUIRED' });
});

test('fails closed on a gap or stale timeframe series', () => {
  const input = inputs();
  input.candles15m = input.candles15m.map((c, i) => i < 10 ? c : { ...c, openTime: c.openTime + 30 * 60_000, closeTime: c.closeTime + 30 * 60_000 });
  assert.throws(() => generateCandidate(input), /gapped_15m/);
  const stale = inputs();
  assert.throws(() => generateCandidate({ ...stale, now: now + 3 * 60 * 60_000 }), /stale_or_open_/);
});

test('rejects higher timeframe conflict rather than forcing a trade direction', () => {
  const input = inputs();
  input.candles1h = series('1h', 30, (i) => { const close = 200 - i * 0.5; return { open: close + 0.1, high: close + 0.2, low: close - 0.2, close, volume: 100 }; });
  assert.equal(generateCandidate(input).reason, 'HIGHER_TIMEFRAME_CONFLICT');
});

test('fails closed when candle timestamps do not follow exact timeframe cadence', () => {
  const input = inputs();
  input.candles15m[10] = { ...input.candles15m[10], openTime: input.candles15m[10].openTime + 1 };
  assert.throws(() => generateCandidate(input), /gapped_15m/);
});

test('rejects higher-timeframe candles that closed after the signal candle', () => {
  const input = inputs();
  const index = input.candles1h.length - 1;
  input.candles1h[index] = { ...input.candles1h[index], closeTime: input.candles15m.at(-1).closeTime + 1 };
  assert.deepEqual(generateCandidate(input), {
    status: 'REJECTED', reason: 'HIGHER_TIMEFRAME_NOT_CLOSED_AT_SIGNAL_TIME',
  });
});
