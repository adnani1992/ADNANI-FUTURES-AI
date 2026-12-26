import test from 'node:test';
import assert from 'node:assert/strict';
import { KucoinFuturesAdapter } from '../src/exchanges/kucoin-futures.js';

const reply = (data, status = 200) => new Response(JSON.stringify({ code: '200000', data }), { status, headers: { 'content-type': 'application/json' } });

test('universe includes only open, linear, perpetual USDT-settled futures', async () => {
  const fixtures = [
    { symbol: 'XBTUSDTM', baseCurrency: 'XBT', quoteCurrency: 'USDT', settleCurrency: 'USDT', status: 'Open', isInverse: false, expireDate: null, multiplier: 0.001, tickSize: 0.1, lotSize: 1, volumeOf24h: 100, turnoverOf24h: 1e6 },
    { symbol: 'ETHUSDTM', baseCurrency: 'ETH', quoteCurrency: 'USDT', settleCurrency: 'USDT', status: 'Open', isInverse: false, expireDate: null, multiplier: 0.01, tickSize: 0.01, lotSize: 1, volumeOf24h: 90, turnoverOf24h: 9e5 },
    { symbol: 'OLDUSDTM', baseCurrency: 'OLD', quoteCurrency: 'USDT', settleCurrency: 'USDT', status: 'Closed', isInverse: false, expireDate: null, multiplier: 1, tickSize: 0.1, lotSize: 1, volumeOf24h: 1, turnoverOf24h: 1 },
    { symbol: 'BTCM', baseCurrency: 'BTC', quoteCurrency: 'USD', settleCurrency: 'XBT', status: 'Open', isInverse: true, expireDate: null, multiplier: 1, tickSize: 0.1, lotSize: 1, volumeOf24h: 1, turnoverOf24h: 1 },
  ];
  const adapter = new KucoinFuturesAdapter({ fetchImpl: async () => reply(fixtures) });
  const universe = await adapter.getUniverse();
  assert.deepEqual(universe.map((x) => x.symbol), ['BTC-USDT', 'ETH-USDT']);
  assert.equal(universe[0].exchangeSymbol, 'XBTUSDTM');
  assert.equal(universe[0].multiplier, 0.001);
});

test('Kline response maps to canonical candles, sorts rows and drops the still-open interval', async () => {
  const now = 1_800_000_000_000;
  const duration = 900_000;
  const lastClosedOpen = Math.floor(now / duration) * duration - duration;
  const rows = [
    [lastClosedOpen, 100, 103, 99, 102, 25, 2500],
    [lastClosedOpen - duration, 98, 101, 97, 100, 20, 2000],
    [lastClosedOpen + duration, 102, 105, 101, 104, 30, 3000],
  ];
  let requested;
  const adapter = new KucoinFuturesAdapter({ fetchImpl: async (url) => { requested = new URL(url); return reply(rows); } });
  const candles = await adapter.getCandles({ exchangeSymbol: 'XBTUSDTM', symbol: 'BTC-USDT', timeframe: '15m', from: lastClosedOpen - duration, to: lastClosedOpen + duration, now });
  assert.equal(requested.pathname, '/api/v1/kline/query');
  assert.equal(requested.searchParams.get('granularity'), '15');
  assert.equal(requested.searchParams.get('symbol'), 'XBTUSDTM');
  assert.equal(candles.length, 2);
  assert.equal(candles[0].symbol, 'BTC-USDT');
  assert.equal(candles[0].openTime, lastClosedOpen - duration);
  assert.equal(candles[1].close, 102);
});

test('rejects unsupported Futures timeframe and request larger than 500-bar page', async () => {
  const adapter = new KucoinFuturesAdapter({ fetchImpl: async () => reply([]) });
  await assert.rejects(() => adapter.getCandles({ exchangeSymbol: 'XBTUSDTM', symbol: 'BTC-USDT', timeframe: '6h', from: 0, to: 1 }), /timeframe/);
  await assert.rejects(() => adapter.getCandles({ exchangeSymbol: 'XBTUSDTM', symbol: 'BTC-USDT', timeframe: '1m', from: 0, to: 501 * 60_000 }), /page_limit/);
});

test('retries a public-pool 429 after the documented reset interval', async () => {
  let calls = 0;
  const adapter = new KucoinFuturesAdapter({ retries: 1, fetchImpl: async () => {
    calls += 1;
    if (calls === 1) return new Response('', { status: 429, headers: { 'gw-ratelimit-reset': '1' } });
    return reply([]);
  } });
  assert.deepEqual(await adapter.getJson('/api/v1/contracts/active'), []);
  assert.equal(calls, 2);
});
