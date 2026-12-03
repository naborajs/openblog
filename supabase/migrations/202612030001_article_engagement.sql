begin;

create table blog.article_views (
  post_id uuid not null references blog.posts(id) on delete cascade,
  viewed_on date not null,
  viewer text not null check (viewer ~ '^[a-f0-9]{64}$'),
  primary key (post_id, viewed_on, viewer)
);
create index article_views_date_idx on blog.article_views (viewed_on, post_id);
create table blog.article_likes (
  post_id uuid not null references blog.posts(id) on delete cascade,
  reader uuid not null,
  liked_at timestamptz not null default now(),
  primary key (post_id, reader)
);
create index article_likes_date_idx on blog.article_likes (liked_at, post_id);

alter table blog.article_views enable row level security;
alter table blog.article_likes enable row level security;
revoke all on blog.article_views, blog.article_likes from public, anon, authenticated;

create function blog.record_readership(target_slug text, viewer_hash text, reader_id uuid)
returns boolean language plpgsql security definer set search_path = ''
as $body$
declare article_id uuid;
begin
  select id into article_id from blog.posts where slug = target_slug and status = 'published';
  if article_id is null then return false; end if;
  if viewer_hash is not null and reader_id is null then
    insert into blog.article_views values (article_id, (now() at time zone 'UTC')::date, viewer_hash)
    on conflict do nothing;
  elsif reader_id is not null and viewer_hash is null then
    insert into blog.article_likes (post_id, reader) values (article_id, reader_id) on conflict do nothing;
  else
    return false;
  end if;
  return true;
end;
$body$;

create view blog.article_readership as
select p.slug, coalesce(v.total, 0)::int as views, coalesce(l.total, 0)::int as likes,
  coalesce(v.recent, 0)::int as recent_views, coalesce(l.recent, 0)::int as recent_likes
from blog.posts p
left join lateral (
  select count(*) total, count(*) filter (where viewed_on >= (now() at time zone 'UTC')::date - 6) recent
  from blog.article_views where post_id = p.id
) v on true
left join lateral (
  select count(*) total, count(*) filter (where liked_at >= now() - interval '7 days') recent
  from blog.article_likes where post_id = p.id
) l on true
where p.status = 'published';

revoke all on blog.article_readership from public, anon, authenticated;
revoke all on function blog.record_readership(text, text, uuid) from public, anon, authenticated;
grant select on blog.article_readership to openblog_runtime;
grant execute on function blog.record_readership(text, text, uuid) to openblog_runtime;

commit;
