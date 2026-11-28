begin;

-- API-key permissions are distinct from human membership/editor permissions.
-- Existing and future keys remain least-privileged unless an administrator
-- explicitly promotes a single key.
alter table blog.api_keys
  add column agent_role text not null default 'contributor',
  add constraint api_keys_agent_role_check
    check (agent_role in ('contributor', 'operator'));

revoke select (agent_role), update (agent_role)
  on blog.api_keys from public, anon, authenticated, openblog_runtime;

create function blog.agent_key_access(key_hash text)
returns table (key_id uuid, agent_role text)
language sql stable security definer set search_path = ''
as $$
  select key.id, key.agent_role
    from blog.api_keys as key
   where key.secret_hash = key_hash
     and key.revoked_at is null
$$;

-- Store only reported NVIDIA usage metadata. Prompts, responses, and API
-- credentials are never saved here. request_id makes agent retries idempotent.
create table blog.agent_token_usage (
  key_id uuid not null references blog.api_keys (id) on delete cascade,
  request_id text not null check (char_length(request_id) between 1 and 160),
  model text not null check (char_length(model) between 1 and 120),
  input_tokens bigint not null check (input_tokens between 0 and 5000000),
  output_tokens bigint not null check (output_tokens between 0 and 5000000),
  recorded_at timestamptz not null default now(),
  primary key (key_id, request_id)
);

create index agent_token_usage_recorded on blog.agent_token_usage (key_id, recorded_at desc);
alter table blog.agent_token_usage enable row level security;
revoke all on blog.agent_token_usage from public, anon, authenticated, openblog_runtime;

create function blog.record_agent_token_usage(
  key_hash text,
  requested_request_id text,
  requested_model_name text,
  input_token_count bigint,
  output_token_count bigint
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  active_key uuid;
begin
  select key.id into active_key
    from blog.api_keys as key
   where key.secret_hash = key_hash
     and key.revoked_at is null
     and key.agent_role = 'operator';
  if not found
     or requested_request_id is null or pg_catalog.char_length(requested_request_id) not between 1 and 160
     or requested_model_name is null or pg_catalog.char_length(requested_model_name) not between 1 and 120
     or input_token_count is null or input_token_count not between 0 and 5000000
     or output_token_count is null or output_token_count not between 0 and 5000000 then
    return false;
  end if;

  insert into blog.agent_token_usage (key_id, request_id, model, input_tokens, output_tokens)
  values (active_key, requested_request_id, requested_model_name, input_token_count, output_token_count)
  on conflict (key_id, request_id) do nothing;
  return found;
end;
$$;

create function blog.agent_token_stats(key_hash text)
returns table (
  total_input_tokens bigint,
  total_output_tokens bigint,
  total_requests bigint,
  daily_input_tokens bigint,
  daily_output_tokens bigint,
  daily_requests bigint,
  last_reset timestamptz,
  daily jsonb
)
language sql stable security definer set search_path = ''
as $$
  with active_key as (
    select key.id
      from blog.api_keys as key
     where key.secret_hash = key_hash
       and key.revoked_at is null
       and key.agent_role = 'operator'
  ),
  current_totals as (
    select coalesce(sum(usage.input_tokens), 0)::bigint as input_tokens,
           coalesce(sum(usage.output_tokens), 0)::bigint as output_tokens,
           count(usage.request_id)::bigint as request_count,
           coalesce(sum(usage.input_tokens) filter (where (usage.recorded_at at time zone 'UTC')::date =
             (pg_catalog.now() at time zone 'UTC')::date), 0)::bigint as today_input_tokens,
           coalesce(sum(usage.output_tokens) filter (where (usage.recorded_at at time zone 'UTC')::date =
             (pg_catalog.now() at time zone 'UTC')::date), 0)::bigint as today_output_tokens,
           count(usage.request_id) filter (where (usage.recorded_at at time zone 'UTC')::date =
             (pg_catalog.now() at time zone 'UTC')::date)::bigint as today_requests
      from active_key
      left join blog.agent_token_usage as usage on usage.key_id = active_key.id
  ),
  daily_usage as (
    select (usage.recorded_at at time zone 'UTC')::date as day,
           sum(usage.input_tokens)::bigint as input_tokens,
           sum(usage.output_tokens)::bigint as output_tokens,
           count(*)::bigint as request_count
      from active_key
      join blog.agent_token_usage as usage on usage.key_id = active_key.id
     where usage.recorded_at >= pg_catalog.now() - interval '30 days'
     group by (usage.recorded_at at time zone 'UTC')::date
  )
  select current_totals.input_tokens, current_totals.output_tokens, current_totals.request_count,
         current_totals.today_input_tokens, current_totals.today_output_tokens, current_totals.today_requests,
         pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'UTC') at time zone 'UTC',
         coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'date', daily_usage.day, 'input_tokens', daily_usage.input_tokens,
           'output_tokens', daily_usage.output_tokens, 'requests', daily_usage.request_count
         ) order by daily_usage.day desc) from daily_usage), '[]'::jsonb)
    from current_totals
$$;

create function blog.check_agent_article(key_hash text, requested_slug text, requested_title text)
returns table (slug_available boolean, title_duplicate boolean, matches jsonb, suggested_slug text)
language sql stable security definer set search_path = ''
as $$
  with active_key as (
    select key.id
      from blog.api_keys as key
     where key.secret_hash = key_hash and key.revoked_at is null
  ), title_matches as (
    select post.slug, post.title, post.summary, post.status, post.published_at
      from blog.posts as post
      cross join active_key
     where pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(post.title), '[[:space:]]+', ' ', 'g'))
           = pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(requested_title), '[[:space:]]+', ' ', 'g'))
       and (post.status = 'published' or (post.status = 'draft' and post.agent_key_id = active_key.id))
     order by post.published_at desc nulls last, post.slug
     limit 5
  ), slug_choice as (
    select candidate.slug
      from active_key
      cross join lateral generate_series(2, 100) as suffix(number)
      cross join lateral (select pg_catalog.regexp_replace(
        pg_catalog.left(requested_slug, 118 - pg_catalog.char_length(suffix.number::text)), '-+$', '')
        || '-' || suffix.number::text as slug) as candidate
     where not exists (select 1 from blog.posts as post where post.slug = candidate.slug)
     order by suffix.number
     limit 1
  )
  select not exists (select 1 from blog.posts as post where post.slug = requested_slug),
         exists (select 1 from title_matches),
         coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(title_matches)) from title_matches), '[]'::jsonb),
         case when not exists (select 1 from blog.posts as post where post.slug = requested_slug)
                    and not exists (select 1 from title_matches)
           then requested_slug else (select slug from slug_choice) end
    from active_key
$$;

create function blog.update_agent_article(key_hash text, requested_slug text, patch jsonb)
returns table (
  updated_slug text,
  updated_summary text,
  updated_body text,
  updated_related_slugs text[],
  updated_cover_url text,
  updated_cover_alt text,
  updated_cover_credit jsonb,
  updated_at timestamptz
)
language plpgsql security definer set search_path = ''
as $$
declare
  active_operator uuid;
  patch_key text;
  requested_related text[];
  cover_digest text;
  credit_key_count integer;
begin
  select key.id into active_operator
    from blog.api_keys as key
   where key.secret_hash = key_hash
     and key.revoked_at is null
     and key.agent_role = 'operator';
  if not found then
    return;
  end if;

  if coalesce(pg_catalog.jsonb_typeof(patch), '') <> 'object'
     or patch = '{}'::jsonb
     or coalesce(requested_slug, '') !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    return;
  end if;
  for patch_key in select pg_catalog.jsonb_object_keys(patch) loop
    if patch_key not in ('cover_url', 'cover_alt', 'cover_credit', 'body', 'summary', 'related_slugs') then
      return;
    end if;
  end loop;

  if patch ? 'summary' and (pg_catalog.jsonb_typeof(patch -> 'summary') <> 'string'
     or pg_catalog.char_length(pg_catalog.btrim(patch ->> 'summary')) not between 1 and 320) then
    return;
  end if;
  if patch ? 'body' and (pg_catalog.jsonb_typeof(patch -> 'body') <> 'string'
     or pg_catalog.char_length(pg_catalog.btrim(patch ->> 'body')) not between 1 and 50000) then
    return;
  end if;

  if patch ? 'related_slugs' then
    if pg_catalog.jsonb_typeof(patch -> 'related_slugs') <> 'array'
       or pg_catalog.jsonb_array_length(patch -> 'related_slugs') > 8 then
      return;
    end if;
    select coalesce(pg_catalog.array_agg(value), '{}'::text[])
      into requested_related
      from pg_catalog.jsonb_array_elements_text(patch -> 'related_slugs') as item(value);
    if pg_catalog.cardinality(requested_related) <>
       (select pg_catalog.count(distinct item) from pg_catalog.unnest(requested_related) as items(item))
       or exists (select 1 from pg_catalog.unnest(requested_related) as items(item)
                   where item !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or item = requested_slug)
       or exists (select 1 from pg_catalog.unnest(requested_related) as items(item)
                   where not exists (select 1 from blog.posts as target
                                      where target.slug = item and target.status = 'published')) then
      return;
    end if;
  end if;

  if patch ? 'cover_url' or patch ? 'cover_alt' or patch ? 'cover_credit' then
    if not (patch ? 'cover_url' and patch ? 'cover_alt' and patch ? 'cover_credit')
       or pg_catalog.jsonb_typeof(patch -> 'cover_url') <> 'string'
       or pg_catalog.jsonb_typeof(patch -> 'cover_alt') <> 'string'
       or pg_catalog.jsonb_typeof(patch -> 'cover_credit') <> 'object'
       or pg_catalog.char_length(pg_catalog.btrim(patch ->> 'cover_alt')) not between 1 and 180 then
      return;
    end if;

    cover_digest := (pg_catalog.regexp_match(
      coalesce(patch ->> 'cover_url', ''),
      '^https://blog[.]naborajs[.]me/media/([0-9a-f]{64})-cover[.](jpg|jpeg|png|webp)$'
    ))[1];
    if cover_digest is null then
      cover_digest := (pg_catalog.regexp_match(
        coalesce(patch ->> 'cover_url', ''),
        '^https://blog[.]naborajs[.]me/media/covers/commons-([0-9a-f]{64})-cover[.]jpg$'
      ))[1];
    end if;
    if cover_digest is null or patch -> 'cover_credit' ->> 'sha256' <> cover_digest then
      return;
    end if;

    select pg_catalog.count(*) into credit_key_count
      from pg_catalog.jsonb_object_keys(patch -> 'cover_credit');
    if credit_key_count <> 9
       or not ((patch -> 'cover_credit') ?& array['provider','creator','license','source_url','license_url','sha256','media_type','visual_review','relevance'])
       or patch -> 'cover_credit' ->> 'provider' <> 'Wikimedia Commons'
       or patch -> 'cover_credit' ->> 'media_type' <> 'photograph'
       or pg_catalog.char_length(pg_catalog.btrim(coalesce(patch -> 'cover_credit' ->> 'creator', ''))) not between 1 and 240
       or pg_catalog.char_length(pg_catalog.btrim(coalesce(patch -> 'cover_credit' ->> 'license', ''))) not between 1 and 120
       or pg_catalog.char_length(pg_catalog.btrim(coalesce(patch -> 'cover_credit' ->> 'visual_review', ''))) not between 20 and 500
       or pg_catalog.char_length(pg_catalog.btrim(coalesce(patch -> 'cover_credit' ->> 'relevance', ''))) not between 20 and 500
       or coalesce(patch -> 'cover_credit' ->> 'source_url', '') !~ '^https://commons[.]wikimedia[.]org/wiki/File:[^/?#[:space:]]+$'
       or coalesce(patch -> 'cover_credit' ->> 'license_url', '') !~ '^https://creativecommons[.]org/(licenses/by/(2[.]0|2[.]5|3[.]0|4[.]0)|publicdomain/(zero|mark)/1[.]0(/deed[.][a-z]{2}(-[A-Z]{2})?)?)/?$'
       or coalesce(patch -> 'cover_credit' ->> 'license', '') !~* '^(CC BY (2[.]0|2[.]5|3[.]0|4[.]0)|CC0( 1[.]0)?|Public domain)$' then
      return;
    end if;
  end if;

  update blog.posts as post
     set summary = case when patch ? 'summary' then pg_catalog.btrim(patch ->> 'summary') else post.summary end,
         body = case when patch ? 'body' then pg_catalog.btrim(patch ->> 'body') else post.body end,
         related_slugs = case when patch ? 'related_slugs' then requested_related else post.related_slugs end,
         cover_url = case when patch ? 'cover_url' then patch ->> 'cover_url' else post.cover_url end,
         cover_alt = case when patch ? 'cover_url' then pg_catalog.btrim(patch ->> 'cover_alt') else post.cover_alt end,
         cover_credit = case when patch ? 'cover_url' then patch -> 'cover_credit' else post.cover_credit end,
         updated_at = pg_catalog.now()
   where post.slug = requested_slug
     and post.status = 'published'
  returning post.slug, post.summary, post.body, post.related_slugs, post.cover_url, post.cover_alt,
            post.cover_credit, post.updated_at
       into updated_slug, updated_summary, updated_body, updated_related_slugs, updated_cover_url,
            updated_cover_alt, updated_cover_credit, updated_at;

  if found then
    return next;
  end if;
end;
$$;

revoke all on function blog.agent_key_access(text),
  blog.record_agent_token_usage(text, text, text, bigint, bigint),
  blog.agent_token_stats(text),
  blog.check_agent_article(text, text, text),
  blog.update_agent_article(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function blog.agent_key_access(text),
  blog.record_agent_token_usage(text, text, text, bigint, bigint),
  blog.agent_token_stats(text),
  blog.check_agent_article(text, text, text),
  blog.update_agent_article(text, text, jsonb)
  to openblog_runtime;

commit;
