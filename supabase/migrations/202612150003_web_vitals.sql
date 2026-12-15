begin;

-- Aggregate only. No URLs, IP addresses, cookies, or visitor IDs are stored.
create table if not exists blog.web_vital_histogram (
  day date not null,
  metric text not null check (metric in ('LCP', 'INP', 'CLS')),
  page text not null check (page in ('home', 'news', 'blogs', 'article', 'other')),
  device text not null check (device in ('mobile', 'desktop')),
  bucket smallint not null check (bucket >= 0 and bucket < case metric when 'LCP' then 11 when 'INP' then 14 else 11 end),
  samples bigint not null default 1 check (samples > 0),
  primary key (day, metric, page, device, bucket)
);
alter table blog.web_vital_histogram enable row level security;
revoke all on blog.web_vital_histogram from public, anon, authenticated;
grant select, insert, update on blog.web_vital_histogram to openblog_runtime;
create policy web_vital_runtime on blog.web_vital_histogram
  for all to openblog_runtime using (true) with check (true);

commit;
