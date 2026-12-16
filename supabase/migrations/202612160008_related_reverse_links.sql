begin;

-- Supports reverse explicit links when finding related published articles.
create index if not exists posts_published_related_links
  on blog.posts using gin (related_slugs)
  where status = 'published';

commit;
