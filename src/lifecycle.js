export function resolveCandleOutcome({ direction, candle, entry, stopLoss, takeProfit, entryTriggered = true }) {
  if (!['LONG', 'SHORT'].includes(direction)) throw new TypeError('invalid_direction');
  const values = [candle?.open, candle?.high, candle?.low, entry, stopLoss, takeProfit].map(Number);
  if (!values.every(Number.isFinite) || values.some((v) => v <= 0)) throw new TypeError('invalid_price_data');
  const [open, high, low] = values;
  if (high < Math.max(open, low) || low > Math.min(open, high)) throw new TypeError('invalid_candle_ohlc');
  if (direction === 'LONG' ? !(stopLoss < entry && takeProfit > entry) : !(stopLoss > entry && takeProfit < entry)) {
    throw new TypeError('invalid_trade_levels');
  }

  if (!entryTriggered) {
    const filledAtOpen = direction === 'LONG' ? open >= entry : open <= entry;
    const touchedEntry = direction === 'LONG' ? high >= entry : low <= entry;
    if (!filledAtOpen && !touchedEntry) return Object.freeze({ status: 'PENDING_ENTRY' });

    // If an entry is first crossed intrabar, OHLC alone cannot establish whether a stop
    // below/above that entry was touched before or after the position became active.
    if (!filledAtOpen) {
      const stopAlsoTouched = direction === 'LONG' ? low <= stopLoss : high >= stopLoss;
      if (stopAlsoTouched) {
        return Object.freeze({ status: 'AMBIGUOUS', resolution: 'ENTRY_STOP_ORDER_REQUIRES_LOWER_TIMEFRAME' });
      }
    }
  }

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
