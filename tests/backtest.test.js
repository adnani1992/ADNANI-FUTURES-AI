import test from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest } from '../src/backtest.js';
import { generateCandidate } from '../src/signal-engine.js';

const now = 1_800_000_000_000;
const duration = { '4h': 14_400_000, '1h': 3_600_000, '15m': 900_000 };
function series(timeframe, count, builder) {
  const ms = duration[timeframe];
  const lastOpen = Math.floor(now / ms) * ms - ms;
  return Array.from({ length: count }, (_, i) => {
    const openTime = lastOpen - (count - 1 - i) * ms;
    return {
      symbol: 'BTC-USDT', timeframe, openTime, closeTime: openTime + ms - 1,
      ...builder(i), source: 'test-fixture', quality: 'valid',
    };
  });
}
const rising = (i) => {
  const close = 100 + i * 0.5;
  return { open: close - 0.1, high: close + 0.2, low: close - 0.2, close, volume: 100 };
};
function fixture() {
  const candles4h = series('4h', 30, rising);
  const candles1h = series('1h', 30, rising);
  const candles15m = series('15m', 30, (i) => {
    if (i < 29) {
      const close = 100 + i * 0.02;
      return { open: close - 0.02, high: close + 0.05, low: close - 0.05, close, volume: 100 };
    }
    const priorHigh = 100 + 28 * 0.02 + 0.05;
    const close = priorHigh + 0.25;
    return { open: close - 0.03, high: close + 0.05, low: close - 0.05, close, volume: 200 };
  });
  return { candles4h, candles1h, candles15m, tickSize: 0.01, roundTripCostRate: 0.0005 };
}
function append15m(input, values) {
  const last = input.candles15m.at(-1);
  const openTime = last.openTime + duration['15m'];
  input.candles15m.push({
    symbol: last.symbol, timeframe: '15m', openTime, closeTime: openTime + duration['15m'] - 1,
    source: 'test-fixture', quality: 'valid', ...values,
  });
}

test('replay uses only closed prefix candles and enters no earlier than the next 15m open', () => {
  const input = fixture();
  const signalCloseTime = input.candles15m.at(-1).closeTime;
  const latestClosed1h = input.candles1h.at(-1);
  const futureOpenTime = latestClosed1h.openTime + duration['1h'];
  input.candles1h.push({
    ...latestClosed1h,
    openTime: futureOpenTime,
    closeTime: futureOpenTime + duration['1h'] - 1,
  });
  const candidate = generateCandidate({
    ...input,
    candles1h: input.candles1h.slice(0, -1),
    now: signalCloseTime,
  });
  assert.equal(candidate.status, 'WATCH');
  append15m(input, {
    open: candidate.entry, high: candidate.tp3 + input.tickSize,
    low: candidate.entry - input.tickSize, close: candidate.tp3, volume: 250,
  });

  const report = runBacktest(input);
  assert.equal(report.signals.length, 1);
  assert.equal(report.signals[0].dataAvailability.signalCloseTime, signalCloseTime);
  assert.ok(report.signals[0].dataAvailability.latest1hCloseTimeUsed <= signalCloseTime);
  assert.ok(report.signals[0].dataAvailability.latest4hCloseTimeUsed <= signalCloseTime);
  assert.equal(report.signals[0].outcome, 'ENTERED_NEXT_15M_OPEN');
  assert.equal(report.trades[0].exitStatus, 'COMPLETED');
  assert.ok(report.trades[0].exitTime > report.trades[0].entryTime);
  assert.equal(report.methodology.entryFill, 'next_15m_open');
  assert.equal(report.methodology.funding, 'not_modeled');
  assert.equal(report.evaluationStatus, 'INSUFFICIENT_SAMPLE');
  assert.equal(report.livePromotionAllowed, false);
  assert.equal(report.metrics.resolvedTrades, 1);
  assert.ok(report.metrics.averageEstimatedCostR > 0);
});

test('replay halts on same-candle stop/target ambiguity and withholds performance metrics', () => {
  const input = fixture();
  const candidate = generateCandidate({ ...input, now: input.candles15m.at(-1).closeTime });
  assert.equal(candidate.status, 'WATCH');
  append15m(input, {
    open: candidate.entry, high: candidate.tp3 + input.tickSize,
    low: candidate.stopLoss - input.tickSize, close: candidate.entry, volume: 250,
  });

  const report = runBacktest(input);
  assert.equal(report.evaluationStatus, 'INCOMPLETE_UNRESOLVED_OUTCOME');
  assert.equal(report.trades[0].exitStatus, 'AMBIGUOUS');
  assert.equal(report.metrics, null);
  assert.equal(report.counts.ambiguousTrades, 1);
});

test('replay refuses missing explicit costs or invalid timeframe data', () => {
  const input = fixture();
  assert.throws(() => runBacktest({ ...input, roundTripCostRate: undefined }), /explicit_valid_cost/);
  const gapped = fixture();
  gapped.candles15m[5] = {
    ...gapped.candles15m[5],
    openTime: gapped.candles15m[5].openTime + 1,
    closeTime: gapped.candles15m[5].closeTime + 1,
  };
  assert.throws(() => runBacktest(gapped), /gapped_15m/);
});
