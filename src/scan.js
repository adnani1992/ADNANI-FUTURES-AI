import { generateCandidate } from './signal-engine.js';
import { KUCOIN_FUTURES_INTERVALS } from './exchanges/kucoin-futures.js';

const LOOKBACK_BARS = 40;

export async function scanContract({ adapter, contract, now = Date.now(), roundTripCostRate, minNetRR = 1.5 }) {
  if (!adapter || !contract?.exchangeSymbol || !contract?.symbol) throw new TypeError('adapter_and_contract_required');
  const timeframes = ['4h', '1h', '15m'];
  const loaded = {};
  for (const timeframe of timeframes) {
    const duration = KUCOIN_FUTURES_INTERVALS[timeframe]?.ms;
    if (!duration) throw new TypeError('unsupported_scan_timeframe');
    const to = Math.floor(now / duration) * duration;
    loaded[timeframe] = await adapter.getCandles({
      exchangeSymbol: contract.exchangeSymbol,
      symbol: contract.symbol,
      timeframe,
      from: to - LOOKBACK_BARS * duration,
      to,
      now,
    });
  }
  const decision = generateCandidate({
    candles4h: loaded['4h'], candles1h: loaded['1h'], candles15m: loaded['15m'],
    now, tickSize: Number(contract.tickSize), roundTripCostRate, minNetRR,
  });
  return Object.freeze({
    exchange: 'kucoin-futures', symbol: contract.symbol,
    scannedAt: new Date(now).toISOString(),
    candles: Object.freeze(Object.fromEntries(timeframes.map((tf) => [tf, loaded[tf].length]))),
    decision,
  });
}
