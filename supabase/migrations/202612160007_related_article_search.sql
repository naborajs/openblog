begin;

-- Match the expression used by related-article discovery.
create index if not exists posts_published_related_search
  on blog.posts using gin (to_tsvector('english'::regconfig,
    coalesce(title, '') || ' ' || coalesce(topic, '') || ' ' || coalesce(summary, '')))
  where status = 'published';

commit;
