begin;

-- Automated edits must retain the publication checks applied to new drafts.
-- Human editor sessions carry openblog.user_id. Cover-only updates do not
-- revalidate legacy prose, so editors can still repair image attribution.
create function blog.check_agent_published_prose()
returns trigger language plpgsql set search_path = '' as $$
declare
  source_count integer;
  distinct_count integer;
begin
  if old.status <> 'published' or new.status <> 'published'
     or new.body is not distinct from old.body
     or coalesce(pg_catalog.current_setting('openblog.user_id', true), '') <> '' then
    return new;
  end if;

  if blog.agent_has_repeated_prose(new.body) then
    raise exception using errcode = '23514', constraint = 'agent_unique_prose',
      message = 'Remove repeated substantial paragraphs before updating.';
  end if;
  if pg_catalog.jsonb_typeof(new.sources) is distinct from 'array' then
    raise exception using errcode = '23514', constraint = 'agent_unique_sources',
      message = 'Provide distinct article sources before updating.';
  end if;
  source_count := pg_catalog.jsonb_array_length(new.sources);
  select pg_catalog.count(distinct pg_catalog.regexp_replace(
    pg_catalog.split_part(pg_catalog.btrim(source.item ->> 'url'), '#', 1), '/+$', ''
  )) into distinct_count
  from pg_catalog.jsonb_array_elements(new.sources) as source(item)
  where pg_catalog.char_length(pg_catalog.btrim(source.item ->> 'url')) > 0;
  if source_count < 3 or distinct_count <> source_count then
    raise exception using errcode = '23514', constraint = 'agent_unique_sources',
      message = 'Provide at least three distinct article sources before updating.';
  end if;
  if new.section = 'news' and not blog.agent_news_citations_sufficient(new.body, new.sources) then
    raise exception using errcode = '23514', constraint = 'agent_news_evidence',
      message = 'Cite at least two distinct listed sources in the news body before updating.';
  end if;
  return new;
end;
$$;

create trigger agent_published_prose_before_update
before update of body on blog.posts
for each row execute function blog.check_agent_published_prose();

revoke all on function blog.check_agent_published_prose() from public, anon, authenticated;
commit;
