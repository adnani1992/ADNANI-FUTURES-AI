const TIMEFRAME_MS = Object.freeze({
  '1m': 60_000, '3m': 180_000, '5m': 300_000, '15m': 900_000,
  '30m': 1_800_000, '1h': 3_600_000, '2h': 7_200_000,
  '4h': 14_400_000, '8h': 28_800_000, '12h': 43_200_000,
  '1d': 86_400_000, '1w': 604_800_000,
});

export function canonicalSymbol(value) {
  if (typeof value !== 'string') throw new TypeError('symbol_must_be_string');
  const symbol = value.trim().toUpperCase().replace(/[\s/_]/g, '-').replace(/-+/g, '-');
  if (!/^[A-Z0-9]{2,20}-[A-Z0-9]{2,20}$/.test(symbol)) throw new TypeError('invalid_symbol');
  return symbol;
}

export function normalizeCandle(input, { timeframe, now = Date.now(), maxAgeMs } = {}) {
  const duration = TIMEFRAME_MS[timeframe];
  if (!duration) throw new TypeError('unsupported_timeframe');
  const candle = {
    symbol: canonicalSymbol(input?.symbol),
    timeframe,
    openTime: Number(input?.openTime),
    closeTime: Number(input?.closeTime),
    open: Number(input?.open), high: Number(input?.high),
    low: Number(input?.low), close: Number(input?.close),
    volume: Number(input?.volume),
    source: typeof input?.source === 'string' ? input.source : '',
  };
  const numbers = [candle.openTime, candle.closeTime, candle.open, candle.high, candle.low, candle.close, candle.volume];
  if (!numbers.every(Number.isFinite) || !candle.source) throw new TypeError('invalid_candle_fields');
  if (candle.openTime < 0 || candle.closeTime <= candle.openTime || candle.closeTime - candle.openTime > duration + 1) {
    throw new TypeError('invalid_candle_time_range');
  }
  if (Math.min(candle.open, candle.high, candle.low, candle.close) <= 0 || candle.volume < 0) {
    throw new TypeError('invalid_candle_values');
  }
  if (candle.high < Math.max(candle.open, candle.close, candle.low) || candle.low > Math.min(candle.open, candle.close, candle.high)) {
    throw new TypeError('invalid_ohlc_relationship');
  }
  if (candle.closeTime > now) throw new TypeError('candle_not_closed');
  if (Number.isFinite(maxAgeMs) && now - candle.closeTime > maxAgeMs) throw new TypeError('stale_candle');
  return Object.freeze({ ...candle, quality: 'valid' });
}

export function assertOrderedCandles(candles) {
  if (!Array.isArray(candles) || candles.length === 0) throw new TypeError('candles_required');
  for (let i = 1; i < candles.length; i += 1) {
    if (candles[i].symbol !== candles[0].symbol || candles[i].timeframe !== candles[0].timeframe) {
      throw new TypeError('mixed_candle_series');
    }
    if (candles[i].openTime <= candles[i - 1].openTime) throw new TypeError('candles_not_strictly_ordered');
  }
  return candles;
}
