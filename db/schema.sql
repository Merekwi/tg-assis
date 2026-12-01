create extension if not exists pgcrypto;

create table if not exists app_users (
  id uuid primary key default gen_random_uuid(),
  telegram_user_id bigint unique not null,
  created_at timestamptz not null default now()
);

create table if not exists assistant_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references app_users(id) on delete cascade,
  name text not null default 'Мой ассистент',
  language text not null default 'ru',
  topic text not null default 'Непринуждённое общение',
  goal text not null default 'Поддерживать естественный и уважительный диалог',
  personality text not null default 'Дружелюбный, тактичный',
  style text not null default 'Кратко и естественно',
  autonomy text not null default 'mixed' check (autonomy in ('manual','mixed','automatic')),
  enabled boolean not null default true,
  model text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists business_connections (
  id text primary key,
  user_id uuid not null references app_users(id) on delete cascade,
  is_enabled boolean not null default false,
  user_chat_id bigint,
  rights jsonb not null default '{}'::jsonb,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists bot_chats (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references app_users(id) on delete cascade,
  chat_id bigint not null unique,
  chat_title text,
  chat_username text,
  chat_first_name text,
  chat_last_name text,
  chat_type text not null default 'group' check (chat_type in ('private','group')),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists chat_settings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_users(id) on delete cascade,
  business_connection_id text not null references business_connections(id) on delete cascade,
  chat_id bigint not null,
  chat_title text,
  chat_username text,
  chat_first_name text,
  chat_last_name text,
  enabled boolean not null default false,
  approval_required boolean not null default false,
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  unique (business_connection_id, chat_id)
);

create table if not exists messages (
  id bigserial primary key,
  user_id uuid not null references app_users(id) on delete cascade,
  business_connection_id text,
  chat_id bigint not null,
  telegram_message_id bigint,
  direction text not null check (direction in ('incoming','outgoing')),
  body text not null,
  created_at timestamptz not null default now()
);

create index if not exists messages_chat_history_idx
  on messages (user_id, chat_id, created_at desc);

create unique index if not exists messages_business_message_unique_idx
  on messages (business_connection_id, chat_id, telegram_message_id)
  where business_connection_id is not null and telegram_message_id is not null;

create table if not exists chat_memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_users(id) on delete cascade,
  chat_id bigint not null,
  summary text not null default '',
  last_message_id bigint not null default 0,
  updated_at timestamptz not null default now(),
  unique (user_id, chat_id)
);

create table if not exists pending_approvals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references app_users(id) on delete cascade,
  business_connection_id text,
  chat_id bigint not null,
  proposed_text text not null,
  reason text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','expired')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index if not exists pending_approvals_user_status_idx
  on pending_approvals (user_id, status, created_at desc);
