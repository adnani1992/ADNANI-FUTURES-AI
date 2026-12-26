export function resolveCandleOutcome({ direction, candle, entry, stopLoss, takeProfit }) {
  if (!['LONG', 'SHORT'].includes(direction)) throw new TypeError('invalid_direction');
  const values = [candle?.open, candle?.high, candle?.low, entry, stopLoss, takeProfit].map(Number);
  if (!values.every(Number.isFinite) || values.some((v) => v <= 0)) throw new TypeError('invalid_price_data');
  const [open, high, low] = values;

  if (direction === 'LONG' && open <= stopLoss) return Object.freeze({ status: 'STOPPED', price: open, reason: 'GAP' });
  if (direction === 'SHORT' && open >= stopLoss) return Object.freeze({ status: 'STOPPED', price: open, reason: 'GAP' });
  if (direction === 'LONG' && open >= takeProfit) return Object.freeze({ status: 'TARGET_HIT', price: takeProfit, reason: 'GAP' });
  if (direction === 'SHORT' && open <= takeProfit) return Object.freeze({ status: 'TARGET_HIT', price: takeProfit, reason: 'GAP' });

  const stopHit = direction === 'LONG' ? low <= stopLoss : high >= stopLoss;
  const targetHit = direction === 'LONG' ? high >= takeProfit : low <= takeProfit;
  if (stopHit && targetHit) return Object.freeze({ status: 'AMBIGUOUS', resolution: 'LOWER_TIMEFRAME_REQUIRED' });
  if (stopHit) return Object.freeze({ status: 'STOPPED', price: stopLoss });
  if (targetHit) return Object.freeze({ status: 'TARGET_HIT', price: takeProfit });
  return Object.freeze({ status: 'OPEN' });
}
