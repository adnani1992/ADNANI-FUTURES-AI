# Security and release boundaries

## Secrets

`TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` must be provisioned with Cloudflare Worker secrets. Never commit them, expose them to the browser, or log them. Use least-privilege Cloudflare and GitHub credentials.

## Webhook

Only `POST /telegram/webhook` is accepted. Requests without a matching `x-telegram-bot-api-secret-token` receive 401. Malformed JSON and invalid update IDs are rejected. Telegram update IDs are stored before processing for duplicate suppression. A processing failure returns 500 to allow Telegram retry; evaluate retention/replay implications before production use.

## Authorization limitations

This foundation has no admin operations and no admin allowlist. Do not add management callbacks/commands until authorization is enforced server-side and tested. Keyboard visibility is not authorization.

## Data

The migration stores Telegram numeric IDs, chat IDs, optional usernames, and first names because replies require chat IDs. Define and implement retention/deletion rules before broad rollout. No existing database is modified by this scaffold.

## Release

Deploy only to a separate staging Worker and isolated D1. Verify migration, health, webhook secret, `/start`, `/help`, `/status`, duplicate delivery, and error/retry behavior. Never claim production readiness based only on local tests.
