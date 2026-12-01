-- Prevent duplicate history entries when Telegram retries a webhook update
-- or the same outgoing business message is observed through both the app and webhook.
create unique index if not exists messages_business_message_unique_idx
  on messages (business_connection_id, chat_id, telegram_message_id)
  where business_connection_id is not null and telegram_message_id is not null;
