# ADNANI FUTURES AI — Rebuild Foundation

Research-only Telegram and Cloudflare Worker foundation. The code is pushed to the isolated `work/telegram-first-mvp` branch and PR #1; no Worker is deployed and the production Telegram bot is not connected. A dedicated staging D1 exists and has the repository migrations applied. The code includes an uncredentialed, read-only KuCoin Futures REST adapter, but a direct API smoke test from the sandbox was blocked by DNS resolution.

## Current scope

- `POST /telegram/webhook`: validates Telegram's webhook secret header, parses updates, persists idempotency, stores the sender record, and responds to `/start`, `/help`, and `/status`.
- `GET /health`: checks D1 reachability and explicitly reports that market/signal engines are not configured.
- D1 migrations: minimal user, Telegram update, signal lifecycle, signal event, audit, and append-only paper-trade ledger tables.
- Pure helpers: canonical symbol/candle validation, stale/open candle rejection, paper-risk math capped at 1%, and conservative candle outcome resolution.
- Read-only KuCoin Futures adapter for active linear USDT-settled contracts and closed OHLCV, plus a single-contract 4h/1h/15m scanner.
- Experimental deterministic breakout candidate engine; emits only `WATCH`, demands an explicit cost assumption, and marks confidence uncalibrated and validation unverified.
- Prefix-only backtest replay and paper-trade lifecycle/DAO; locally tested and migrated to the dedicated staging D1, but not yet run on verified historical market data or connected to Worker workflows.
- Node built-in tests and CI syntax/test checks.

Not implemented: production wiring of the adapter/engine and paper ledger into Worker workflows, Telegram event delivery/outbox and recipient opt-in, verified live exchange access from Cloudflare, historical-data backtest run, funding/slippage separation, walk-forward and out-of-sample validation, admin allowlist, subscriptions, dashboard, universe-wide Cron scanning, or production deployment. The strategy is not validated and no performance claims are made. No trade execution exists or is planned in this foundation. A signal table is a schema only, not evidence of production signal generation.

## Local tests

Requires Node.js 20+.

```sh
npm run check
npm test
```

## Cloudflare status (staging database only)

1. Dedicated D1 `adnani-futures-ai-rebuild-staging` (`abb879f3-d653-431a-86d0-0ca228b095b7`) was created; migrations `0001_init.sql` and `0002_paper_ledger.sql` were applied and the schema/history were read-back verified.
2. `wrangler.toml` targets only `adnani-futures-ai-rebuild-staging`; no Worker has been deployed.
3. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` as Worker secrets; never place them in this repository.
4. A separate staging Worker may be deployed later, then its health and bot behavior must be validated end-to-end.
5. Do not point the production Telegram bot at any Worker until a separate release review and explicit approval.

## Safe defaults

- Fail closed if required bindings are missing.
- Telegram update IDs are deduplicated in D1.
- No secret values are returned in API responses or printed by application code.
- Unknown bot features are explicitly described as not implemented.
- This repository is not a verified backup of either existing repository. Preserve old repositories and databases until a proper backup and comparison are done.
