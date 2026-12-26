export async function recordUpdateOnce(db, updateId) {
  const result = await db.prepare(
    'INSERT OR IGNORE INTO telegram_updates (update_id, received_at) VALUES (?, ?)',
  ).bind(updateId, new Date().toISOString()).run();
  return Number(result.meta?.changes ?? 0) === 1;
}

export async function releaseUpdate(db, updateId) {
  await db.prepare('DELETE FROM telegram_updates WHERE update_id = ?').bind(updateId).run();
}

export async function upsertUser(db, user) {
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO users (telegram_user_id, chat_id, username, first_name, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(telegram_user_id) DO UPDATE SET
      chat_id = excluded.chat_id,
      username = excluded.username,
      first_name = excluded.first_name,
      updated_at = excluded.updated_at
  `).bind(user.telegramUserId, user.chatId, user.username, user.firstName, now, now).run();
}

function assertPaperState(state) {
  if (!state || typeof state.id !== 'string' || !state.id || typeof state.symbol !== 'string'
      || !['LONG', 'SHORT'].includes(state.direction) || typeof state.status !== 'string'
      || typeof state.terminal !== 'boolean' || !Array.isArray(state.events)) {
    throw new TypeError('invalid_paper_trade_state');
  }
  if (state.lastProcessedCloseTime !== null && !Number.isSafeInteger(state.lastProcessedCloseTime)) {
    throw new TypeError('invalid_paper_trade_time');
  }
}

function paperStateValues(state) {
  assertPaperState(state);
  return [state.symbol, state.direction, state.status, state.lastProcessedCloseTime,
    state.terminal ? 1 : 0, JSON.stringify(state)];
}

/** Create an immutable-identity ledger row. Existing IDs are never overwritten. */
export async function createPaperTradeRecord(db, state, createdAt = new Date().toISOString()) {
  const [symbol, direction, status, lastClose, terminal, stateJson] = paperStateValues(state);
  const result = await db.prepare(`
    INSERT OR IGNORE INTO paper_trades
      (trade_id, symbol, direction, status, last_processed_close_time, terminal, state_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(state.id, symbol, direction, status, lastClose, terminal, stateJson, createdAt, createdAt).run();
  if (Number(result.meta?.changes ?? 0) !== 1) throw new Error('paper_trade_id_already_exists');
  return Object.freeze({ created: true, tradeId: state.id });
}

/**
 * Compare-and-swap the current state and append deterministic event IDs atomically.
 * D1 batch is transactional. Replayed identical steps are reported as duplicates;
 * stale or divergent writers are rejected instead of overwriting newer state.
 */
export async function savePaperTradeStep(db, previousState, nextState, events = [], updatedAt = new Date().toISOString()) {
  assertPaperState(previousState);
  const [symbol, direction, status, nextClose, terminal, nextJson] = paperStateValues(nextState);
  if (previousState.id !== nextState.id || previousState.symbol !== nextState.symbol
      || previousState.direction !== nextState.direction || previousState.terminal
      || !Number.isSafeInteger(nextClose)
      || (previousState.lastProcessedCloseTime !== null && nextClose <= previousState.lastProcessedCloseTime)
      || !Array.isArray(events)) throw new TypeError('invalid_paper_trade_transition');
  if (events.some((event) => !event || typeof event.type !== 'string' || !Number.isSafeInteger(event.time))) {
    throw new TypeError('invalid_paper_trade_events');
  }

  const statements = [db.prepare(`
    UPDATE paper_trades
    SET status = ?, last_processed_close_time = ?, terminal = ?, state_json = ?, updated_at = ?
    WHERE trade_id = ? AND symbol = ? AND direction = ?
      AND last_processed_close_time IS ? AND terminal = 0
  `).bind(status, nextClose, terminal, nextJson, updatedAt,
    previousState.id, symbol, direction, previousState.lastProcessedCloseTime)];

  events.forEach((event, index) => {
    const eventId = `${nextState.id}:${event.time}:${index}`;
    const eventJson = JSON.stringify(event);
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO paper_trade_events
        (event_id, trade_id, event_time, event_index, event_type, details_json)
      SELECT ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM paper_trades
        WHERE trade_id = ? AND last_processed_close_time = ? AND state_json = ?
      )
    `).bind(eventId, nextState.id, event.time, index, event.type, eventJson,
      nextState.id, nextClose, nextJson));
  });

  const results = await db.batch(statements);
  const updated = Number(results[0]?.meta?.changes ?? 0) === 1;
  const eventsInserted = results.slice(1).reduce((total, result) => total + Number(result.meta?.changes ?? 0), 0);
  if (updated) return Object.freeze({ status: 'UPDATED', eventsInserted });

  const current = await db.prepare('SELECT state_json FROM paper_trades WHERE trade_id = ?')
    .bind(nextState.id).first();
  if (current?.state_json === nextJson) return Object.freeze({ status: 'ALREADY_SAVED', eventsInserted: 0 });
  return Object.freeze({ status: 'CONFLICT', eventsInserted: 0 });
}
