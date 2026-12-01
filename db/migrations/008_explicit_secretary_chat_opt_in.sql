-- A secretary chat must never auto-reply merely because Telegram delivered an update.
-- New and existing secretary chats stay off until the owner explicitly enables them in the Mini App.
alter table chat_settings alter column enabled set default false;

update chat_settings set enabled = false;
