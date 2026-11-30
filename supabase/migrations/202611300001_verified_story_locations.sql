begin;

alter table blog.posts
  add column locations jsonb not null default '[]'::jsonb;

create function blog.valid_story_locations(candidate jsonb, source_list jsonb)
returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  location jsonb;
  source_url text;
  latitude numeric;
  longitude numeric;
  location_key text;
  seen_locations jsonb := '{}'::jsonb;
begin
  if coalesce(pg_catalog.jsonb_typeof(candidate), '') <> 'array' then
    return false;
  end if;
  if pg_catalog.jsonb_array_length(candidate) > 8 then
    return false;
  end if;
  if coalesce(pg_catalog.jsonb_typeof(source_list), '') <> 'array' then
    return false;
  end if;

  for location in select item.value from pg_catalog.jsonb_array_elements(candidate) as item(value) loop
    if coalesce(pg_catalog.jsonb_typeof(location), '') <> 'object' then
      return false;
    end if;
    if (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(location)) <> 5
       or not (location ?& array['name', 'latitude', 'longitude', 'source_url', 'verified'])
       or pg_catalog.jsonb_typeof(location -> 'name') <> 'string'
       or pg_catalog.char_length(pg_catalog.btrim(location ->> 'name')) not between 1 and 120
       or pg_catalog.jsonb_typeof(location -> 'latitude') <> 'number'
       or pg_catalog.jsonb_typeof(location -> 'longitude') <> 'number'
       or pg_catalog.jsonb_typeof(location -> 'source_url') <> 'string'
       or pg_catalog.jsonb_typeof(location -> 'verified') <> 'boolean'
       or location ->> 'verified' <> 'true' then
      return false;
    end if;

    latitude := (location ->> 'latitude')::numeric;
    longitude := (location ->> 'longitude')::numeric;
    source_url := location ->> 'source_url';
    if latitude not between -90 and 90
       or longitude not between -180 and 180
       or pg_catalog.char_length(source_url) not between 1 and 1200
       or source_url !~ '^https://[^/@[:space:]?#]+(/[^[:space:]]*)?$'
       or not exists (
         select 1 from pg_catalog.jsonb_array_elements(source_list) as source(value)
          where source.value ->> 'url' = source_url
       ) then
      return false;
    end if;
    location_key := pg_catalog.lower(pg_catalog.btrim(location ->> 'name')) || '|' ||
      latitude::text || '|' || longitude::text || '|' || source_url;
    if seen_locations ? location_key then
      return false;
    end if;
    seen_locations := seen_locations || pg_catalog.jsonb_build_object(location_key, true);
  end loop;
  return true;
end;
$$;

alter table blog.posts
  add constraint posts_locations_match_sources
  check (blog.valid_story_locations(locations, sources));

grant update (locations) on blog.posts to openblog_runtime;

create function blog.update_agent_article_with_locations(key_hash text, requested_slug text, patch jsonb)
returns table (updated_slug text, updated_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
declare
  patch_key text;
  core_patch jsonb;
  current_sources jsonb;
begin
  if not exists (
    select 1 from blog.api_keys as key
     where key.secret_hash = key_hash
       and key.revoked_at is null
       and key.agent_role = 'operator'
  ) then
    return;
  end if;

  if coalesce(pg_catalog.jsonb_typeof(patch), '') <> 'object'
     or patch = '{}'::jsonb
     or coalesce(requested_slug, '') !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    return;
  end if;
  for patch_key in select pg_catalog.jsonb_object_keys(patch) loop
    if patch_key not in ('cover_url', 'cover_alt', 'cover_credit', 'body', 'summary', 'related_slugs', 'locations') then
      return;
    end if;
  end loop;

  if patch ? 'locations' then
    select post.sources into current_sources
      from blog.posts as post
     where post.slug = requested_slug and post.status = 'published'
     for update;
    if not found or not blog.valid_story_locations(patch -> 'locations', current_sources) then
      return;
    end if;
  end if;

  core_patch := patch - 'locations';
  if core_patch <> '{}'::jsonb then
    select result.updated_slug, result.updated_at into updated_slug, updated_at
      from blog.update_agent_article(key_hash, requested_slug, core_patch) as result;
    if not found then
      return;
    end if;
  end if;

  if patch ? 'locations' then
    update blog.posts as post
       set locations = patch -> 'locations', updated_at = pg_catalog.now()
     where post.slug = requested_slug and post.status = 'published'
    returning post.slug, post.updated_at into updated_slug, updated_at;
    if not found then
      return;
    end if;
  end if;
  return next;
end;
$$;

revoke all on function blog.valid_story_locations(jsonb, jsonb),
  blog.update_agent_article_with_locations(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function blog.valid_story_locations(jsonb, jsonb) to openblog_runtime;
grant execute on function blog.update_agent_article_with_locations(text, text, jsonb) to openblog_runtime;

commit;
