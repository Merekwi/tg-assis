-- Persist the permissions granted to a Telegram Business bot connection.
alter table business_connections
  add column if not exists rights jsonb not null default '{}'::jsonb;
