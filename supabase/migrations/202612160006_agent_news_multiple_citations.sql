begin;

-- Count distinct listed sources actually referenced in prose. This checks
-- citation structure only; editors still need to verify the underlying claims.
create function blog.agent_news_citations_sufficient(body text, sources jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  prose text;
  reference text;
  source_index integer;
  cited integer[] := '{}';
begin
  if body is null or pg_catalog.jsonb_typeof(sources) is distinct from 'array' then
    return false;
  end if;
  prose := pg_catalog.regexp_replace(body, $re$~~~[^\n]*\n.*?~~~$re$, '', 'gs');
  prose := pg_catalog.regexp_replace(prose, pg_catalog.repeat(pg_catalog.chr(96), 3)
    || $re$[^\n]*\n.*?$re$ || pg_catalog.repeat(pg_catalog.chr(96), 3), '', 'gs');
  prose := pg_catalog.regexp_replace(prose, $re$\x60[^\x60\n]*\x60$re$, '', 'g');

  for reference in select (pg_catalog.regexp_matches(prose, $re$\[([0-9]{1,3})\](?!\()$re$, 'g'))[1]
  loop
    source_index := reference::integer;
    if source_index between 1 and pg_catalog.jsonb_array_length(sources)
       and not source_index = any(cited) then
      cited := pg_catalog.array_append(cited, source_index);
    end if;
  end loop;

  for reference in select (pg_catalog.regexp_matches(prose,
    $re$\[[^]\n]+\]\((https://[^[:space:]()]+)\)$re$, 'g'))[1]
  loop
    select item.ordinality::integer into source_index
      from pg_catalog.jsonb_array_elements(sources) with ordinality as item(value, ordinality)
     where item.value ->> 'url' = reference
     limit 1;
    if found and not source_index = any(cited) then
      cited := pg_catalog.array_append(cited, source_index);
    end if;
  end loop;
  return pg_catalog.cardinality(cited) >= 2;
end;
$$;

create or replace function blog.check_agent_news_evidence()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status <> 'draft' or new.status <> 'published' or new.section <> 'news'
     or new.agent_key_id is null
     or coalesce(pg_catalog.current_setting('openblog.user_id', true), '') <> '' then
    return new;
  end if;
  if not blog.agent_news_citations_sufficient(new.body, new.sources) then
    raise exception using errcode = '23514', constraint = 'agent_news_evidence',
      message = 'Cite at least two distinct listed sources in the news body before publishing.';
  end if;
  return new;
end;
$$;

revoke all on function blog.agent_news_citations_sufficient(text, jsonb) from public, anon, authenticated;
grant execute on function blog.agent_news_citations_sufficient(text, jsonb) to openblog_runtime;
commit;
