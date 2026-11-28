begin;

-- A cover is publishable only when its first-party URL contains the SHA-256
-- digest of the downloaded raster and its Commons photo-rights record matches.
create function blog.agent_cover_metadata_valid(
  requested_cover_url text,
  requested_cover_alt text,
  requested_cover_credit jsonb
)
returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  cover_digest text;
  credit_key_count integer;
begin
  if requested_cover_url is null
     or pg_catalog.char_length(pg_catalog.btrim(coalesce(requested_cover_alt, ''))) not between 1 and 180
     or pg_catalog.jsonb_typeof(requested_cover_credit) is distinct from 'object' then
    return false;
  end if;

  cover_digest := (pg_catalog.regexp_match(
    requested_cover_url,
    '^https://blog[.]naborajs[.]me/media/([0-9a-f]{64})-cover[.](jpg|jpeg|png|webp)$'
  ))[1];
  if cover_digest is null then
    cover_digest := (pg_catalog.regexp_match(
      requested_cover_url,
      '^https://blog[.]naborajs[.]me/media/covers/commons-([0-9a-f]{64})-cover[.]jpg$'
    ))[1];
  end if;
  if cover_digest is null then return false; end if;

  select pg_catalog.count(*) into credit_key_count
    from pg_catalog.jsonb_object_keys(requested_cover_credit);
  if credit_key_count <> 9
     or not (requested_cover_credit ?& array['provider','creator','license','source_url','license_url','sha256','media_type','visual_review','relevance'])
     or requested_cover_credit ->> 'sha256' is distinct from cover_digest
     or requested_cover_credit ->> 'provider' is distinct from 'Wikimedia Commons'
     or requested_cover_credit ->> 'media_type' is distinct from 'photograph'
     or pg_catalog.char_length(pg_catalog.btrim(coalesce(requested_cover_credit ->> 'creator', ''))) not between 1 and 240
     or pg_catalog.char_length(pg_catalog.btrim(coalesce(requested_cover_credit ->> 'license', ''))) not between 1 and 120
     or pg_catalog.char_length(pg_catalog.btrim(coalesce(requested_cover_credit ->> 'visual_review', ''))) not between 20 and 500
     or pg_catalog.char_length(pg_catalog.btrim(coalesce(requested_cover_credit ->> 'relevance', ''))) not between 20 and 500
     or coalesce(requested_cover_credit ->> 'source_url', '') !~ '^https://commons[.]wikimedia[.]org/wiki/File:[^/?#[:space:]]+$'
     or coalesce(requested_cover_credit ->> 'license_url', '') !~ '^https://creativecommons[.]org/(licenses/by/(2[.]0|2[.]5|3[.]0|4[.]0)|publicdomain/(zero|mark)/1[.]0(/deed[.][a-z]{2}(-[A-Z]{2})?)?)/?$'
     or coalesce(requested_cover_credit ->> 'license', '') !~* '^(CC BY (2[.]0|2[.]5|3[.]0|4[.]0)|CC0( 1[.]0)?|Public domain)$' then
    return false;
  end if;
  return true;
end;
$$;

create function blog.attach_agent_draft_cover(
  key_hash text,
  requested_slug text,
  requested_cover_url text,
  requested_cover_alt text,
  requested_cover_credit jsonb
)
returns table (
  updated_slug text,
  updated_cover_url text,
  updated_cover_alt text,
  updated_cover_credit jsonb,
  updated_at timestamptz
)
language plpgsql security definer set search_path = ''
as $$
declare
  active_operator uuid;
begin
  select key.id into active_operator
    from blog.api_keys as key
   where key.secret_hash = key_hash
     and key.revoked_at is null
     and key.agent_role = 'operator';
  if not found
     or coalesce(requested_slug, '') !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
     or not blog.agent_cover_metadata_valid(requested_cover_url, requested_cover_alt, requested_cover_credit) then
    return;
  end if;

  update blog.posts as post
     set cover_url = requested_cover_url,
         cover_alt = pg_catalog.btrim(requested_cover_alt),
         cover_credit = requested_cover_credit,
         updated_at = pg_catalog.now()
   where post.slug = requested_slug
     and post.status = 'draft'
     and post.agent_key_id = active_operator
  returning post.slug, post.cover_url, post.cover_alt, post.cover_credit, post.updated_at
       into updated_slug, updated_cover_url, updated_cover_alt, updated_cover_credit, updated_at;

  if found then return next; end if;
end;
$$;

-- Retain strict source, length, and heading checks while allowing the
-- content-addressed cover produced by /api/v1/media. A draft cannot publish
-- without a verified upload and matching Commons rights record.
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

revoke all on function blog.agent_cover_metadata_valid(text, text, jsonb),
  blog.attach_agent_draft_cover(text, text, text, text, jsonb),
  blog.publish_agent_draft(text, uuid)
  from public, anon, authenticated;
grant execute on function blog.attach_agent_draft_cover(text, text, text, text, jsonb),
  blog.publish_agent_draft(text, uuid)
  to openblog_runtime;

commit;
