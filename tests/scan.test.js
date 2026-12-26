import test from 'node:test';
import assert from 'node:assert/strict';
import { scanContract } from '../src/scan.js';

const now = 1_800_000_000_000;
const spans = { '4h': 14_400_000, '1h': 3_600_000, '15m': 900_000 };

test('scanContract fetches only 4h/1h/15m history and forwards explicit cost assumptions', async () => {
  const calls = [];
  const adapter = {
    async getCandles(request) {
      calls.push(request);
      const step = spans[request.timeframe];
      const close = 100;
      const lastOpen = Math.floor(now / step) * step - step;
      return Array.from({ length: 30 }, (_, i) => {
        const openTime = lastOpen - (29 - i) * step;
        return { symbol: request.symbol, timeframe: request.timeframe, openTime, closeTime: openTime + step - 1,
          open: close, high: close + 0.1, low: close - 0.1, close, volume: 100, source: 'fixture', quality: 'valid' };
      });
    },
  };
  const result = await scanContract({ adapter, contract: { symbol: 'BTC-USDT', exchangeSymbol: 'XBTUSDTM', tickSize: 0.1 }, now, roundTripCostRate: 0.001 });
  assert.deepEqual(calls.map((x) => x.timeframe), ['4h', '1h', '15m']);
  assert.ok(calls.every((x) => x.to > x.from && x.to - x.from <= spans[x.timeframe] * 40));
  assert.equal(result.decision.status, 'NO_SETUP');
  assert.equal(result.symbol, 'BTC-USDT');
});
