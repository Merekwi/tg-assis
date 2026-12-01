-- Make Telegram Business optional and add standard group-chat support.
create table if not exists bot_chats (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references app_users(id) on delete cascade,
  chat_id bigint not null unique,
  chat_title text,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table pending_approvals alter column business_connection_id drop not null;
