begin;

-- Supports the published-only public byline archive and its pagination.
create index if not exists posts_published_byline
  on blog.posts (author_name, published_at desc, slug)
  where status = 'published';

commit;
