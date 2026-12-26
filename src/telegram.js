export async function sendTelegramMessage(env, chatId, text, replyMarkup) {
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, reply_markup: replyMarkup, disable_web_page_preview: true }),
  });
  if (!response.ok) throw new Error('telegram_send_failed');
  const data = await response.json();
  if (!data.ok) throw new Error('telegram_send_failed');
  return data.result;
}
