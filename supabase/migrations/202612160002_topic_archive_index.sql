begin;

create index if not exists posts_published_topic
  on blog.posts (section, topic, published_at desc, slug)
  where status = 'published';

commit;
