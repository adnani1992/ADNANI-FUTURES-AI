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
