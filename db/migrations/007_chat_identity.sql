-- Persist the Telegram identity fields needed for useful chat labels.
alter table chat_settings add column if not exists chat_title text;
alter table chat_settings add column if not exists chat_username text;
alter table chat_settings add column if not exists chat_first_name text;
alter table chat_settings add column if not exists chat_last_name text;

alter table bot_chats add column if not exists chat_username text;
alter table bot_chats add column if not exists chat_first_name text;
alter table bot_chats add column if not exists chat_last_name text;
