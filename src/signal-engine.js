import { assertOrderedCandles } from './market-data.js';

export const STRATEGY_VERSION = 'mtf-breakout-v0.1.0';
const MIN_BARS = 25;
const TIMEFRAME_MS = Object.freeze({ '4h': 14_400_000, '1h': 3_600_000, '15m': 900_000 });

function ema(values, period) {
  if (values.length < period) throw new RangeError('insufficient_ema_history');
  const alpha = 2 / (period + 1);
  let value = values.slice(0, period).reduce((sum, n) => sum + n, 0) / period;
  for (const point of values.slice(period)) value = point * alpha + value * (1 - alpha);
  return value;
}

function atr(candles, period = 14) {
  if (candles.length < period + 1) throw new RangeError('insufficient_atr_history');
  const ranges = [];
  for (let i = 1; i < candles.length; i += 1) {
    const current = candles[i];
    const previousClose = candles[i - 1].close;
    ranges.push(Math.max(current.high - current.low, Math.abs(current.high - previousClose), Math.abs(current.low - previousClose)));
  }
  return ranges.slice(-period).reduce((sum, value) => sum + value, 0) / period;
}

function checkSeries(candles, timeframe, now) {
  assertOrderedCandles(candles);
  if (candles.length < MIN_BARS) throw new RangeError(`insufficient_${timeframe}_history`);
  if (candles.some((c) => c.quality !== 'valid' || c.timeframe !== timeframe)) throw new TypeError(`invalid_${timeframe}_series`);
  const interval = TIMEFRAME_MS[timeframe];
  for (let i = 1; i < candles.length; i += 1) {
    if (candles[i].openTime - candles[i - 1].openTime !== interval) throw new Error(`gapped_${timeframe}_series`);
  }
  if (candles.at(-1).closeTime > now || now - candles.at(-1).closeTime > interval * 1.1) throw new Error(`stale_or_open_${timeframe}_series`);
}

function trend(candles) {
  const closes = candles.map((c) => c.close);
  const currentEma = ema(closes, 20);
  const priorEma = ema(closes.slice(0, -1), 20);
  const close = closes.at(-1);
  if (close > currentEma && currentEma > priorEma) return 'LONG';
  if (close < currentEma && currentEma < priorEma) return 'SHORT';
  return 'FLAT';
}

function roundToTick(value, tick, direction) {
  const units = value / tick;
  const rounded = direction === 'down' ? Math.floor(units + 1e-12)
    : direction === 'up' ? Math.ceil(units - 1e-12) : Math.round(units);
  return Number((rounded * tick).toPrecision(14));
}

export function generateCandidate({ candles4h, candles1h, candles15m, now = Date.now(), tickSize, roundTripCostRate, minNetRR = 1.5 }) {
  for (const [candles, tf] of [[candles4h, '4h'], [candles1h, '1h'], [candles15m, '15m']]) checkSeries(candles, tf, now);
  const symbol = candles15m[0].symbol;
  if ([...candles4h, ...candles1h].some((c) => c.symbol !== symbol)) throw new TypeError('mixed_symbol_timeframes');
  const signalCloseTime = candles15m.at(-1).closeTime;
  if (candles4h.at(-1).closeTime > signalCloseTime || candles1h.at(-1).closeTime > signalCloseTime) {
    return Object.freeze({ status: 'REJECTED', reason: 'HIGHER_TIMEFRAME_NOT_CLOSED_AT_SIGNAL_TIME' });
  }
  if (!Number.isFinite(tickSize) || tickSize <= 0) return Object.freeze({ status: 'REJECTED', reason: 'EXCHANGE_TICK_SIZE_REQUIRED' });
  if (!Number.isFinite(roundTripCostRate) || roundTripCostRate < 0 || roundTripCostRate >= 0.1) {
    return Object.freeze({ status: 'REJECTED', reason: 'COST_ASSUMPTION_REQUIRED_OR_INVALID' });
  }
  if (!Number.isFinite(minNetRR) || minNetRR <= 0) throw new TypeError('invalid_min_net_rr');

  const higherTrend = trend(candles4h);
  const middleTrend = trend(candles1h);
  if (higherTrend === 'FLAT' || higherTrend !== middleTrend) {
    return Object.freeze({ status: 'NO_SETUP', reason: 'HIGHER_TIMEFRAME_CONFLICT', higherTrend, middleTrend });
  }

  const last = candles15m.at(-1);
  const prior = candles15m.slice(-21, -1);
  const priorHigh = Math.max(...prior.map((c) => c.high));
  const priorLow = Math.min(...prior.map((c) => c.low));
  const direction = higherTrend === 'LONG' && last.close > priorHigh ? 'LONG'
    : higherTrend === 'SHORT' && last.close < priorLow ? 'SHORT' : null;
  if (!direction) return Object.freeze({ status: 'NO_SETUP', reason: 'NO_CLOSED_15M_BREAKOUT', higherTrend, middleTrend });

  const averageVolume = prior.reduce((sum, c) => sum + c.volume, 0) / prior.length;
  if (!(averageVolume > 0) || last.volume < averageVolume) {
    return Object.freeze({ status: 'NO_SETUP', reason: 'VOLUME_CONFIRMATION_FAILED', higherTrend, middleTrend });
  }
  const volatility = atr(candles15m);
  if (!(volatility > 0) || volatility / last.close > 0.08) {
    return Object.freeze({ status: 'NO_SETUP', reason: 'VOLATILITY_GATE_FAILED', higherTrend, middleTrend });
  }

  const entry = roundToTick(last.close, tickSize, 'nearest');
  const rawStop = direction === 'LONG' ? entry - 1.5 * volatility : entry + 1.5 * volatility;
  const stopLoss = roundToTick(rawStop, tickSize, direction === 'LONG' ? 'down' : 'up');
  const risk = Math.abs(entry - stopLoss);
  if (!(risk > 0) || stopLoss <= 0) return Object.freeze({ status: 'NO_SETUP', reason: 'INVALID_ROUNDED_LEVELS' });
  const cost = entry * roundTripCostRate;
  const netRiskRewardToTP3 = (3 * risk - cost) / (risk + cost);
  if (!Number.isFinite(netRiskRewardToTP3) || netRiskRewardToTP3 < minNetRR) {
    return Object.freeze({ status: 'NO_SETUP', reason: 'NET_RISK_REWARD_GATE_FAILED', grossRiskRewardToTP3: 3, netRiskRewardToTP3 });
  }
  const targets = direction === 'LONG'
    ? { tp1: roundToTick(entry + risk, tickSize, 'up'), tp2: roundToTick(entry + 2 * risk, tickSize, 'up'), tp3: roundToTick(entry + 3 * risk, tickSize, 'up') }
    : { tp1: roundToTick(entry - risk, tickSize, 'down'), tp2: roundToTick(entry - 2 * risk, tickSize, 'down'), tp3: roundToTick(entry - 3 * risk, tickSize, 'down') };
  const createdAt = new Date(now).toISOString();
  return Object.freeze({
    id: `kucoin-futures:${symbol}:15m:${last.openTime}:${direction}:${STRATEGY_VERSION}`,
    symbol, exchange: 'kucoin-futures', direction, timeframe: '15m', status: 'WATCH',
    entry, stopLoss, ...targets, tickSize, atr14: volatility, grossRiskRewardToTP3: 3, netRiskRewardToTP3,
    estimatedRoundTripCostRate: roundTripCostRate, strategy: 'closed-candle-mtf-breakout-volume-atr',
    strategyVersion: STRATEGY_VERSION, createdAt, source: last.source, sourceCandleOpenTime: last.openTime,
    higherTimeframeBias: { '4h': higherTrend, '1h': middleTrend },
    confidence: 'NOT_CALIBRATED', validation: 'UNVERIFIED_RESEARCH_CANDIDATE',
    execution: 'NO_ORDERS; WATCH_ONLY',
  });
}
