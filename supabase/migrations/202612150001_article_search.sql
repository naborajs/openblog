begin;

-- Keep the expression identical to the ranked query in src/store.mjs.
-- This index covers published OpenBlog articles only.
create index if not exists posts_published_search
  on blog.posts using gin (to_tsvector('english'::regconfig,
    coalesce(title, '') || ' ' || coalesce(topic, '') || ' ' ||
    coalesce(summary, '') || ' ' || coalesce(body, '')))
  where status = 'published';

commit;
