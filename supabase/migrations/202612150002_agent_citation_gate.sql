begin;

-- Check numbered prose citations against the existing source list. Code
-- examples and explicit Markdown links are excluded from this check.
create function blog.agent_citations_valid(body text, sources jsonb)
returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  prose text;
  citation text;
  source_count integer;
begin
  if body is null or pg_catalog.jsonb_typeof(sources) is distinct from 'array' then
    return false;
  end if;
  source_count := pg_catalog.jsonb_array_length(sources);
  prose := pg_catalog.regexp_replace(body, $re$```[^\n]*\n.*?```|~~~[^\n]*\n.*?~~~$re$, '', 'gs');
  prose := pg_catalog.regexp_replace(prose, $re$`[^`\n]*`$re$, '', 'g');
  for citation in
    select (pg_catalog.regexp_matches(prose, $re$\[([0-9]{1,3})\](?!\()$re$, 'g'))[1]
  loop
    if citation::integer < 1 or citation::integer > source_count then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

-- Keep the existing authorization and quality checks, adding the citation
-- check to the same atomic update that publishes the draft.
create or replace function blog.publish_agent_draft(key_hash text, draft_id uuid)
returns table (post_id uuid, article_slug text, publication_status text, published_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
declare
  approved_user uuid;
  approved_key uuid;
begin
  select api_key.user_id, api_key.id
    into approved_user, approved_key
    from blog.api_keys as api_key
   where api_key.secret_hash = key_hash
     and api_key.revoked_at is null
     and api_key.auto_publish is true;

  if not found then return; end if;

  update blog.posts as post
     set status = 'published',
         published_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   where post.id = draft_id
     and post.status = 'draft'
     and post.author_id = approved_user
     and post.agent_key_id = approved_key
     and post.section in ('news', 'teaching', 'find-out')
     and blog.agent_cover_metadata_valid(post.cover_url, post.cover_alt, post.cover_credit)
     and pg_catalog.jsonb_array_length(post.sources) >= 3
     and blog.agent_citations_valid(post.body, post.sources)
     and (
       select pg_catalog.count(*)
         from pg_catalog.jsonb_array_elements(post.sources) as source(item)
        where source.item ->> 'url' ~ '^https://[^/@[:space:]]+([/?#].*)?$'
          and pg_catalog.char_length(pg_catalog.btrim(source.item ->> 'title')) between 1 and 180
     ) = pg_catalog.jsonb_array_length(post.sources)
     and (
       select pg_catalog.count(distinct pg_catalog.lower((pg_catalog.regexp_match(source.item ->> 'url', '^https://([^/:?#]+)'))[1]))
         from pg_catalog.jsonb_array_elements(post.sources) as source(item)
     ) >= 2
     and pg_catalog.cardinality(pg_catalog.regexp_split_to_array(pg_catalog.btrim(post.body), '\s+')) >=
         case when post.section = 'news' then 250 else 650 end
     and (
       select pg_catalog.count(*)
         from pg_catalog.regexp_matches(post.body, '(^|\n)#{2,3}[ \t]+', 'g')
     ) >= case when post.section = 'news' then 2 else 3 end
     and post.body !~* '(lorem ipsum|todo:|citation needed|insert (source|citation|example)|to be added)'
  returning post.id, post.slug, post.status, post.published_at
       into post_id, article_slug, publication_status, published_at;

  if found then
    return next;
    return;
  end if;

  select post.id, post.slug, post.status, post.published_at
    into post_id, article_slug, publication_status, published_at
    from blog.posts as post
   where post.id = draft_id
     and post.status = 'published'
     and post.author_id = approved_user
     and post.agent_key_id = approved_key;

  if found then return next; end if;
end;
$$;

revoke all on function blog.agent_citations_valid(text, jsonb) from public, anon, authenticated;
revoke all on function blog.publish_agent_draft(text, uuid) from public, anon, authenticated;
grant execute on function blog.publish_agent_draft(text, uuid) to openblog_runtime;

commit;
