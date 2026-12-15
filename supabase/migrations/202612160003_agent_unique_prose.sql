begin;

-- Automated publication must not repeat substantial prose paragraphs.
-- This checks exact normalized paragraphs only and cannot establish accuracy.
create function blog.agent_has_repeated_prose(body text)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  prose text;
  paragraph text;
  normalized text;
  seen text[] := array[]::text[];
  fence text := pg_catalog.repeat(pg_catalog.chr(96), 3);
begin
  if body is null then return false; end if;
  prose := pg_catalog.regexp_replace(body, fence || $re$[^\n]*\n.*?$re$ || fence || '|~~~[^\n]*\n.*?~~~', '', 'gs');
  for paragraph in select pg_catalog.regexp_split_to_table(prose, $re$\n[ \t\r]*\n+$re$)
  loop
    -- Headings, lists, tables and quotations may legitimately repeat.
    if paragraph ~ $re$(^|\n)[ \t]*(#{1,6}[ \t]|>|[-*+][ \t]|[0-9]+\.[ \t]|\|)$re$ then
      continue;
    end if;
    normalized := pg_catalog.lower(pg_catalog.btrim(pg_catalog.regexp_replace(paragraph, '\s+', ' ', 'g')));
    if pg_catalog.char_length(normalized) < 100 then continue; end if;
    if normalized = any(seen) then return true; end if;
    seen := pg_catalog.array_append(seen, normalized);
  end loop;
  return false;
end;
$$;

create function blog.check_agent_unique_prose()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status = 'draft' and new.status = 'published' and new.agent_key_id is not null
     and blog.agent_has_repeated_prose(new.body) then
    raise exception using errcode = '23514', constraint = 'agent_unique_prose',
      message = 'Remove repeated substantial paragraphs before publishing.';
  end if;
  return new;
end;
$$;

create trigger agent_unique_prose_before_publish
before update of status on blog.posts
for each row execute function blog.check_agent_unique_prose();

revoke all on function blog.agent_has_repeated_prose(text) from public;
revoke all on function blog.check_agent_unique_prose() from public;
grant execute on function blog.agent_has_repeated_prose(text) to openblog_runtime;

commit;
