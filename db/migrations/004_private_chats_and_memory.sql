-- Track ordinary one-to-one bot chats in the Mini App and checkpoint persistent memory summaries.
alter table bot_chats
  add column if not exists chat_type text not null default 'group';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'bot_chats_chat_type_check'
      and conrelid = 'bot_chats'::regclass
  ) then
    alter table bot_chats
      add constraint bot_chats_chat_type_check
      check (chat_type in ('private', 'group'));
  end if;
end $$;

alter table chat_memories
  add column if not exists last_message_id bigint not null default 0;
