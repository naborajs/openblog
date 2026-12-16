begin;

-- Require a source reference in the news body when an agent publishes.
-- This is a structural check. Editors must still verify each claim.
create function blog.check_agent_news_evidence()
returns trigger language plpgsql set search_path = '' as $$
declare
  prose text;
  reference text;
  fence text := pg_catalog.repeat(pg_catalog.chr(96), 3);
begin
  if old.status <> 'draft' or new.status <> 'published' or new.section <> 'news'
     or new.agent_key_id is null
     or coalesce(pg_catalog.current_setting('openblog.user_id', true), '') <> '' then
    return new;
  end if;
  if pg_catalog.jsonb_typeof(new.sources) is distinct from 'array' then
    raise exception using errcode = '23514', constraint = 'agent_news_evidence',
      message = 'Cite a listed source in the news body before publishing.';
  end if;
  prose := pg_catalog.regexp_replace(coalesce(new.body, ''),
    fence || $re$[^\n]*\n.*?$re$ || fence || '|~~~[^\n]*\n.*?~~~', '', 'gs');
  prose := pg_catalog.regexp_replace(prose, $re$`[^`\n]*`$re$, '', 'g');
  for reference in select (pg_catalog.regexp_matches(prose, $re$\[([0-9]{1,3})\](?!\()$re$, 'g'))[1]
  loop
    if reference::integer between 1 and pg_catalog.jsonb_array_length(new.sources) then
      return new;
    end if;
  end loop;
  for reference in select (pg_catalog.regexp_matches(prose,
    $re$\[[^]\n]+\]\((https://[^[:space:]()]+)\)$re$, 'g'))[1]
  loop
    if exists (select 1 from pg_catalog.jsonb_array_elements(new.sources) as source(item)
      where source.item ->> 'url' = reference) then
      return new;
    end if;
  end loop;
  raise exception using errcode = '23514', constraint = 'agent_news_evidence',
    message = 'Cite a listed source in the news body before publishing.';
end;
$$;

create trigger agent_news_evidence_before_publish
before update of status on blog.posts
for each row execute function blog.check_agent_news_evidence();

revoke all on function blog.check_agent_news_evidence() from public, anon, authenticated;
commit;
