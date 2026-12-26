import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCandle, assertOrderedCandles } from '../src/market-data.js';
import { calculateRiskReward, estimatePositionSize } from '../src/risk.js';
import { resolveCandleOutcome, createPaperTradeState, advancePaperTrade } from '../src/lifecycle.js';

const now = 1_800_000_000_000;
const raw = {
  symbol: 'btc_usdt', openTime: now - 3_600_000, closeTime: now - 1,
  open: 100, high: 112, low: 98, close: 110, volume: 50, source: 'test-fixture',
};

test('normalizes and accepts valid closed candle; rejects open, stale and inconsistent candles', () => {
  const candle = normalizeCandle(raw, { timeframe: '1h', now, maxAgeMs: 10_000 });
  assert.equal(candle.symbol, 'BTC-USDT');
  assert.equal(candle.quality, 'valid');
  assert.throws(() => normalizeCandle({ ...raw, closeTime: now + 1 }, { timeframe: '1h', now }), /not_closed/);
  assert.throws(() => normalizeCandle(raw, { timeframe: '1h', now, maxAgeMs: 0 }), /stale/);
  assert.throws(() => normalizeCandle({ ...raw, high: 99 }, { timeframe: '1h', now }), /ohlc/);
});

test('ordered candle validation rejects mixed series and out-of-order input', () => {
  const a = normalizeCandle(raw, { timeframe: '1h', now });
  const b = normalizeCandle({ ...raw, openTime: raw.openTime + 3_600_000, closeTime: raw.closeTime + 3_600_000 }, { timeframe: '1h', now: now + 3_600_000 });
  assert.equal(assertOrderedCandles([a, b]).length, 2);
  assert.throws(() => assertOrderedCandles([b, a]), /ordered/);
});

test('risk math validates long and short geometry and enforces <=1% paper risk', () => {
  const rr = calculateRiskReward({ direction: 'LONG', entry: 100, stopLoss: 95, takeProfit: 115, fees: 0.001, slippage: 0.001 });
  assert.equal(rr.risk, 5);
  assert.ok(rr.riskReward > 0);
  assert.throws(() => calculateRiskReward({ direction: 'LONG', entry: 100, stopLoss: 105, takeProfit: 110 }), /geometry/);
  assert.equal(estimatePositionSize({ equity: 10_000, riskFraction: 0.01, entry: 100, stopLoss: 95 }).riskBudget, 100);
  assert.throws(() => estimatePositionSize({ equity: 10_000, riskFraction: 0.02, entry: 100, stopLoss: 95 }), /risk_limit/);
});

test('lifecycle reports ambiguous same-candle stop and target without optimistic resolution', () => {
  const outcome = resolveCandleOutcome({ direction: 'LONG', candle: { open: 100, high: 116, low: 94 }, entry: 100, stopLoss: 95, takeProfit: 115 });
  assert.deepEqual(outcome, { status: 'AMBIGUOUS', resolution: 'LOWER_TIMEFRAME_REQUIRED' });
});

test('lifecycle recognizes adverse opening gap at the open price', () => {
  const outcome = resolveCandleOutcome({ direction: 'LONG', candle: { open: 90, high: 98, low: 88 }, entry: 100, stopLoss: 95, takeProfit: 110 });
  assert.deepEqual(outcome, { status: 'STOPPED', price: 90, reason: 'GAP' });
});

test('lifecycle does not evaluate exits before a pending entry is reached', () => {
  const outcome = resolveCandleOutcome({
    direction: 'LONG', candle: { open: 99, high: 99.5, low: 98 }, entry: 100, stopLoss: 95, takeProfit: 110,
    entryTriggered: false,
  });
  assert.deepEqual(outcome, { status: 'PENDING_ENTRY' });
});

test('lifecycle enters when the entry is reached and conservatively flags an entry/stop collision', () => {
  const activated = resolveCandleOutcome({
    direction: 'LONG', candle: { open: 99, high: 105, low: 98 }, entry: 100, stopLoss: 95, takeProfit: 110,
    entryTriggered: false,
  });
  assert.deepEqual(activated, { status: 'OPEN' });
  const ambiguous = resolveCandleOutcome({
    direction: 'LONG', candle: { open: 99, high: 101, low: 94 }, entry: 100, stopLoss: 95, takeProfit: 110,
    entryTriggered: false,
  });
  assert.deepEqual(ambiguous, { status: 'AMBIGUOUS', resolution: 'ENTRY_STOP_ORDER_REQUIRES_LOWER_TIMEFRAME' });
});

test('lifecycle validates candle geometry and directionally ordered trade levels', () => {
  assert.throws(() => resolveCandleOutcome({ direction: 'LONG', candle: { open: 100, high: 99, low: 98 }, entry: 100, stopLoss: 95, takeProfit: 110 }), /invalid_candle_ohlc/);
  assert.throws(() => resolveCandleOutcome({ direction: 'LONG', candle: { open: 100, high: 102, low: 99 }, entry: 100, stopLoss: 101, takeProfit: 110 }), /invalid_trade_levels/);
});

function paperTrade() {
  return createPaperTradeState({
    id: 'paper-test-1', symbol: 'BTC-USDT', direction: 'LONG',
    entry: 100, stopLoss: 95, tp1: 105, tp2: 110, tp3: 115, roundTripCostRate: 0.001,
  });
}

function paperCandle(index, values) {
  const openTime = index * 900_000;
  return { openTime, closeTime: openTime + 899_999, ...values };
}

test('paper lifecycle fills only after entry and closes equal tranches at TP1/TP2/TP3', () => {
  let state = paperTrade();
  const step = (candle) => { state = advancePaperTrade(state, candle).state; };
  step(paperCandle(0, { open: 99, high: 99.5, low: 98, close: 99 }));
  assert.equal(state.status, 'PENDING_ENTRY');

  step(paperCandle(1, { open: 100, high: 106, low: 99.5, close: 105 }));
  assert.equal(state.status, 'TP1');
  assert.ok(Math.abs(state.remainingFraction - 2 / 3) < 1e-12);
  step(paperCandle(2, { open: 106, high: 111, low: 105.5, close: 110 }));
  assert.equal(state.status, 'TP2');
  assert.ok(Math.abs(state.remainingFraction - 1 / 3) < 1e-12);
  step(paperCandle(3, { open: 111, high: 116, low: 110.5, close: 115 }));
  assert.equal(state.status, 'COMPLETED');
  assert.equal(state.remainingFraction, 0);
  assert.deepEqual(state.filledTargets, [1, 2, 3]);
  assert.ok(Math.abs(state.netR - 1.98) < 1e-12);
  assert.deepEqual(state.events.map((event) => event.type), ['ENTRY_FILLED', 'TP1', 'TP2', 'TP3', 'COMPLETED']);
});

test('paper lifecycle carries a remaining position to stop after TP1 and flags same-candle TP/SL ambiguity', () => {
  let state = paperTrade();
  state = advancePaperTrade(state, paperCandle(0, { open: 100, high: 106, low: 99.5, close: 105 })).state;
  state = advancePaperTrade(state, paperCandle(1, { open: 103, high: 104, low: 94, close: 96 })).state;
  assert.equal(state.status, 'STOPPED');
  assert.ok(state.netR < 0);

  const ambiguous = advancePaperTrade(paperTrade(), paperCandle(0, { open: 100, high: 106, low: 94, close: 101 })).state;
  assert.equal(ambiguous.status, 'AMBIGUOUS');
  assert.equal(ambiguous.terminal, true);
  assert.equal(ambiguous.netR, 0);
});

test('paper lifecycle rejects duplicate or out-of-order candles', () => {
  const state = advancePaperTrade(paperTrade(), paperCandle(0, { open: 99, high: 99.5, low: 98, close: 99 })).state;
  assert.throws(() => advancePaperTrade(state, paperCandle(0, { open: 99, high: 99.5, low: 98, close: 99 })), /not_strictly_ordered/);
});
