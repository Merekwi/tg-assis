-- Support separate private-chat profiles and incremental long-term memory.
alter table bot_chats
  add column if not exists chat_type text not null default 'group';

alter table chat_memories
  add column if not exists last_message_id bigint;
