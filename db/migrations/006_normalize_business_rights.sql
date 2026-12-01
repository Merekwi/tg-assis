-- Older deployments stored the rights object as a JSON string inside jsonb.
-- Convert those scalar strings into real JSON objects so can_reply is readable.
update business_connections
set rights = (rights #>> '{}')::jsonb,
    updated_at = now()
where jsonb_typeof(rights) = 'string'
  and jsonb_typeof((rights #>> '{}')::jsonb) = 'object';
