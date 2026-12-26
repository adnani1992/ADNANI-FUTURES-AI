import { normalizeCandle } from '../market-data.js';

const API = 'https://api-futures.kucoin.com';
const INTERVALS = Object.freeze({
  '1m': { granularity: 1, ms: 60_000 }, '3m': { granularity: 3, ms: 180_000 },
  '5m': { granularity: 5, ms: 300_000 }, '15m': { granularity: 15, ms: 900_000 },
  '30m': { granularity: 30, ms: 1_800_000 }, '1h': { granularity: 60, ms: 3_600_000 },
  '2h': { granularity: 120, ms: 7_200_000 }, '4h': { granularity: 240, ms: 14_400_000 },
  '8h': { granularity: 480, ms: 28_800_000 }, '12h': { granularity: 720, ms: 43_200_000 },
  '1d': { granularity: 1440, ms: 86_400_000 }, '1w': { granularity: 10080, ms: 604_800_000 },
});
const MAX_CANDLES = 500;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function quoteSymbol(contract) {
  const base = String(contract.displayBaseCurrency || contract.baseCurrency || '').toUpperCase();
  const normalizedBase = base === 'XBT' ? 'BTC' : base;
  return `${normalizedBase}-USDT`;
}

export class KucoinFuturesAdapter {
  constructor({ fetchImpl = fetch, baseUrl = API, timeoutMs = 10_000, retries = 2 } = {}) {
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.timeoutMs = timeoutMs;
    this.retries = retries;
  }

  async getJson(path, query = {}) {
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    let lastError;
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      try {
        const response = await this.fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(this.timeoutMs) });
        if (response.status === 429 || response.status >= 500) {
          if (attempt === this.retries) throw new Error(`kucoin_http_${response.status}`);
          const retryHeader = Number(response.headers.get('retry-after'));
          const resetHeaderMs = Number(response.headers.get('gw-ratelimit-reset'));
          const delayMs = Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader * 1000
            : Number.isFinite(resetHeaderMs) && resetHeaderMs > 0 ? resetHeaderMs + 50 : 250 * (2 ** attempt);
          await sleep(Math.min(delayMs, 10_000));
          continue;
        }
        if (!response.ok) throw new Error(`kucoin_http_${response.status}`);
        const payload = await response.json();
        if (payload?.code !== '200000') throw new Error('kucoin_api_error');
        return payload.data;
      } catch (error) {
        lastError = error;
        if (attempt === this.retries || error?.name === 'AbortError' || error?.name === 'TimeoutError') break;
        if (/^kucoin_http_4(?!29)/.test(String(error?.message)) || error?.message === 'kucoin_api_error') break;
        await sleep(250 * (2 ** attempt));
      }
    }
    throw lastError ?? new Error('kucoin_request_failed');
  }

  async getUniverse({ quote = 'USDT' } = {}) {
    const data = await this.getJson('/api/v1/contracts/active');
    if (!Array.isArray(data)) throw new Error('kucoin_invalid_contract_list');
    return data
      .filter((c) => c && c.status === 'Open' && c.settleCurrency === quote && c.quoteCurrency === quote && c.isInverse === false && c.expireDate == null)
      .map((c) => ({
        exchange: 'kucoin-futures', exchangeSymbol: c.symbol, symbol: quoteSymbol(c),
        baseCurrency: c.baseCurrency, quoteCurrency: c.quoteCurrency, settleCurrency: c.settleCurrency,
        contractType: c.type, multiplier: Number(c.multiplier), tickSize: Number(c.tickSize),
        lotSize: Number(c.lotSize), volume24hContracts: Number(c.volumeOf24h),
        turnover24h: Number(c.turnoverOf24h), status: c.status, observedAt: Date.now(),
      }))
      .filter((c) => /^([A-Z0-9]+)-USDT$/.test(c.symbol) && [c.multiplier, c.tickSize, c.lotSize, c.volume24hContracts, c.turnover24h].every(Number.isFinite) && c.multiplier > 0 && c.tickSize > 0 && c.lotSize > 0);
  }

  async getCandles({ exchangeSymbol, symbol, timeframe, from, to, now = Date.now() }) {
    const interval = INTERVALS[timeframe];
    if (!interval) throw new TypeError('unsupported_kucoin_futures_timeframe');
    if (!/^[A-Z0-9]{2,30}$/.test(String(exchangeSymbol))) throw new TypeError('invalid_exchange_symbol');
    if (typeof symbol !== 'string' || !/^[A-Z0-9]+-USDT$/.test(symbol)) throw new TypeError('invalid_canonical_symbol');
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from) throw new TypeError('invalid_time_range');
    // KuCoin may include both boundary timestamps, so allow at most 499 intervals (500 rows).
    if (to - from >= interval.ms * MAX_CANDLES) throw new RangeError('range_exceeds_kucoin_page_limit');

    const rows = await this.getJson('/api/v1/kline/query', { symbol: exchangeSymbol, granularity: interval.granularity, from, to });
    if (!Array.isArray(rows)) throw new Error('kucoin_invalid_kline_response');
    if (rows.some((row) => !Array.isArray(row) || row.length < 6)) throw new Error('kucoin_invalid_kline_row');
    const candles = rows.filter((row) => Number(row[0]) + interval.ms - 1 <= now).map((row) => {
      const [openTime, open, high, low, close, volume] = row;
      return normalizeCandle({
        symbol, openTime: Number(openTime), closeTime: Number(openTime) + interval.ms - 1,
        open, high, low, close, volume, source: 'kucoin-futures-rest',
      }, { timeframe, now });
    }).sort((a, b) => a.openTime - b.openTime);

    for (let i = 1; i < candles.length; i += 1) {
      if (candles[i].openTime === candles[i - 1].openTime) throw new Error('kucoin_duplicate_candle');
    }
    return candles;
  }
}

export { INTERVALS as KUCOIN_FUTURES_INTERVALS, MAX_CANDLES as KUCOIN_MAX_CANDLES };
