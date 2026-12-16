begin;

-- A repeated URL or a different fragment of the same page is one source.
-- Check at publication so existing drafts cannot bypass the rule.
create function blog.check_agent_unique_sources()
returns trigger language plpgsql set search_path = '' as $$
declare
  source_count integer;
  distinct_count integer;
begin
  -- Human editorial publication carries a verified account identity.
  if old.status <> 'draft' or new.status <> 'published' or new.agent_key_id is null
     or coalesce(pg_catalog.current_setting('openblog.user_id', true), '') <> '' then
    return new;
  end if;
  if pg_catalog.jsonb_typeof(new.sources) is distinct from 'array' then
    raise exception using errcode = '23514', constraint = 'agent_unique_sources',
      message = 'Provide distinct article sources before publishing.';
  end if;
  source_count := pg_catalog.jsonb_array_length(new.sources);
  select pg_catalog.count(distinct pg_catalog.regexp_replace(
    pg_catalog.split_part(pg_catalog.btrim(source.item ->> 'url'), '#', 1), '/+$', ''
  )) into distinct_count
  from pg_catalog.jsonb_array_elements(new.sources) as source(item)
  where pg_catalog.char_length(pg_catalog.btrim(source.item ->> 'url')) > 0;
  if source_count < 3 or distinct_count <> source_count then
    raise exception using errcode = '23514', constraint = 'agent_unique_sources',
      message = 'Provide at least three distinct article sources before publishing.';
  end if;
  return new;
end;
$$;

create trigger agent_unique_sources_before_publish
before update of status on blog.posts
for each row execute function blog.check_agent_unique_sources();

revoke all on function blog.check_agent_unique_sources() from public, anon, authenticated;
commit;
