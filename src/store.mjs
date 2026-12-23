import { randomBytes, createHash } from 'node:crypto';
import { Pool } from 'pg';
import { demoArticles } from './demo.mjs';
import { validByline } from './bylines.mjs';
import { minimumIndexedTopicArticles, validTopic } from './topics.mjs';
import { definitionTopic, foldTopic, topicMatches } from './connections.mjs';
import { isSlug, RequestError } from './content.mjs';
import { sitemapShardSize } from './sitemaps.mjs';

const articleFields = [
  'section', 'title', 'topic', 'summary', 'body', 'cover_url', 'cover_alt',
  'video_url', 'video_captions', 'transcript', 'sources', 'locations', 'related_slugs',
];
const jsonArticleFields = new Set(['sources', 'locations']);
const hashKey = (key) => createHash('sha256').update(key).digest('hex');
function agentEditorialError(error, action) {
  if (error.code === '23514') {
    const messages = {
      agent_unique_prose: `Remove repeated substantial paragraphs before ${action}.`,
      agent_unique_sources: `Provide at least three distinct article sources before ${action}.`,
      agent_news_evidence: `Cite at least two distinct listed sources in the news body before ${action}.`,
    };
    if (Object.hasOwn(messages, error.constraint)) throw new RequestError(422, messages[error.constraint]);
  }
  throw error;
}
// Match the full displayed place as well as individual names, so identically
// named cities can be distinguished by their region and country.
const placeMatch = `(lower(btrim(place_item.value ->> 'name')) = lower(btrim($7))
  or lower(btrim(coalesce(place_item.value ->> 'region', ''))) = lower(btrim($7))
  or lower(btrim(coalesce(place_item.value ->> 'country', ''))) = lower(btrim($7))
  or lower(concat_ws(', ', nullif(btrim(place_item.value ->> 'name'), ''),
    case when nullif(btrim(place_item.value ->> 'region'), '') <> btrim(place_item.value ->> 'name')
      then nullif(btrim(place_item.value ->> 'region'), '') end,
    case when nullif(btrim(place_item.value ->> 'country'), '') is distinct from btrim(place_item.value ->> 'name')
      and nullif(btrim(place_item.value ->> 'country'), '') is distinct from nullif(btrim(place_item.value ->> 'region'), '')
      then nullif(btrim(place_item.value ->> 'country'), '') end)) = lower(btrim($7))
  or exists (select 1 from unnest(string_to_array(place_item.value ->> 'name', ',')) as name_part(part)
    where lower(btrim(name_part.part)) = lower(btrim($7))))`;
// Keep geographic filtering consistent with the verified locations shown to readers.
const verifiedPlace = `place_item.value -> 'verified' = 'true'::jsonb
  and jsonb_typeof(place_item.value -> 'latitude') = 'number'
  and jsonb_typeof(place_item.value -> 'longitude') = 'number'
  and case when jsonb_typeof(place_item.value -> 'latitude') = 'number'
    then (place_item.value ->> 'latitude')::numeric between -90 and 90 else false end
  and case when jsonb_typeof(place_item.value -> 'longitude') = 'number'
    then (place_item.value ->> 'longitude')::numeric between -180 and 180 else false end
  and place_item.value ->> 'source_url' ~ '^https://[^/@[:space:]?#]+(/[^[:space:]]*)?$'
  and exists (select 1 from jsonb_array_elements(sources) as source(value)
    where source.value ->> 'url' = place_item.value ->> 'source_url')`;
const connectionStopwords = new Set([
  'about', 'after', 'also', 'and', 'are', 'because', 'been', 'being', 'can', 'does', 'each', 'for',
  'from', 'have', 'how', 'into', 'its', 'may', 'more', 'most', 'not', 'of', 'or', 'our', 'should',
  'some', 'than', 'that', 'the', 'their', 'them', 'there', 'these', 'they', 'this', 'those', 'through',
  'under', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'with', 'would', 'you', 'your',
  'article', 'guide', 'news', 'tutorial', 'update',
]);
const connectionSearchText = (article) => [...new Set(
  // Topic equality is handled separately. Its broad label should not match
  // every article in a desk through the text-search branch.
  [article.title, article.summary].join(' ').normalize('NFC').match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}+#.-]*/gu) ?? [],
)].map((term) => term.toLowerCase())
  .filter((term) => term.length >= 3 && !/^\d+$/.test(term) && !connectionStopwords.has(term))
  .slice(0, 32)
  .join(' OR ');

function tokenizeSearchText(value) {
  return String(value ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function searchDemoArticles(articles, search) {
  const query = search.trim().toLowerCase();
  if (!query) return articles;
  const terms = [...new Set(tokenizeSearchText(query))];
  const termSet = new Set(terms);
  const matches = [];
  if (terms.length) {
    for (const article of articles) {
      const fieldTokens = [article.title, article.topic, article.summary, article.body].map(tokenizeSearchText);
      const fieldSets = fieldTokens.map((tokens) => new Set(tokens));
      if (!terms.every((term) => fieldSets.some((set) => set.has(term)))) continue;
      const [titleHits, topicHits, summaryHits] = fieldSets.slice(0, 3)
        .map((set) => terms.filter((term) => set.has(term)).length);
      let occurrences = 0;
      for (const tokens of fieldTokens) {
        for (const token of tokens) if (termSet.has(token)) occurrences++;
      }
      const score = (titleHits === terms.length ? 100 : 0)
        + (titleHits ? 10 + (titleHits / terms.length) * 10 : 0)
        + (topicHits / terms.length) * 2
        + (summaryHits / terms.length)
        + occurrences / (occurrences + 10);
      matches.push({ article, score });
    }
  }
  const results = matches.length
    ? matches
    : articles
      .filter((article) => [article.title, article.summary, article.topic]
        .filter((value) => typeof value === 'string' && value.length > 0)
        .join(' ')
        .toLowerCase()
        .includes(query))
      .map((article) => ({ article, score: 0 }));
  return results
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const dateDiff = (Date.parse(b.article.published_at) || 0) - (Date.parse(a.article.published_at) || 0);
      if (dateDiff) return dateDiff;
      const slugA = a.article.slug ?? '';
      const slugB = b.article.slug ?? '';
      return slugA < slugB ? -1 : slugA > slugB ? 1 : 0;
    })
    .map(({ article }) => article);
}

export function createStore(databaseUrl, existingPool) {
  const pool = existingPool ?? (databaseUrl && new Pool({ connectionString: databaseUrl, max: 5 }));
  let catalog = null;
  let catalogExpires = 0;
  let catalogRequest = null;
  let catalogVersion = 0;
  function withDefinition(item) {
    const definition = definitionTopic(item.title);
    return { ...item, term: foldTopic(definition), termLength: definition.length };
  }
  function invalidateCatalog() {
    catalogVersion++;
    catalog = null;
    catalogRequest = null;
  }
  async function connectionCatalog() {
    if (catalog && Date.now() < catalogExpires) return catalog;
    if (!catalogRequest) {
      const version = catalogVersion;
      const pending = pool.query(`select slug, title from blog.posts where status = 'published' order by slug limit 5001`)
        .then(({ rows }) => {
          const entries = rows.map(withDefinition);
          if (version === catalogVersion) { catalog = entries; catalogExpires = Date.now() + 5000; }
          return entries;
        }).finally(() => { if (catalogRequest === pending) catalogRequest = null; });
      catalogRequest = pending;
    }
    return catalogRequest;
  }

  async function withIdentity(user, run) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('openblog.user_id', $1, true)", [user?.id ?? '']);
      const result = await run(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function createDraft(client, actor, article, idempotencyKey = null) {
    const values = articleFields.map((field) => jsonArticleFields.has(field) ? JSON.stringify(article[field]) : article[field]);
    const stem = article.title.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 85).replace(/-$/, '') || 'article';
    const slug = stem + '-' + randomBytes(5).toString('hex');
    const result = await client.query(
      `insert into blog.posts (author_id, author_name, slug, agent_key_id, idempotency_key, ${articleFields.join(', ')})
       values (${Array.from({ length: 5 + values.length }, (_, index) => '$' + (index + 1)).join(', ')})
       on conflict (agent_key_id, idempotency_key) do nothing returning id, slug, status`,
      [actor.id, actor.name, slug, actor.keyId ?? null, idempotencyKey, ...values],
    );
    if (result.rows[0]) return { ...result.rows[0], created: true };
    const prior = await client.query('select id, slug, status from blog.posts where agent_key_id = $1 and idempotency_key = $2',
      [actor.keyId, idempotencyKey]);
    return { ...prior.rows[0], created: false };
  }

  return {
    demo: !pool,
    async close() { await pool?.end(); },
    async articles({ section = '', topic = '', search = '', place = '', limit = 24, offset = 0, blogOnly = false } = {}) {
      if (!pool) {
        const wantedPlace = place.trim().toLocaleLowerCase('en');
        const eligible = demoArticles.filter((article) =>
          (!section || article.section === section) && (!topic || article.topic === topic) && (!blogOnly || article.section !== 'news')
          && (!place || article.locations?.some((location) => location?.verified === true &&
            [location.name, location.region, location.country,
              [...new Set([location.name, location.region, location.country].filter((part) => typeof part === 'string' && part.trim()).map((part) => part.trim()))].join(', ')].some((value) => typeof value === 'string' &&
              (value.trim().toLocaleLowerCase('en') === wantedPlace ||
                value.split(',').some((part) => part.trim().toLocaleLowerCase('en') === wantedPlace))))));
        return (search.trim() ? searchDemoArticles(eligible, search) : eligible).slice(offset, offset + limit);
      }
      if (search) {
        // Keep the vector expression identical to posts_published_search.
        const vector = "to_tsvector('english'::regconfig, coalesce(title, '') || ' ' || coalesce(topic, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(body, ''))";
        const fields = 'slug, title, summary, section, topic, cover_url, cover_alt, cover_credit, video_url, sources, locations, author_name, published_at, updated_at';
        const result = await pool.query(
          `with search_query as (select websearch_to_tsquery('english', $3) as terms),
           eligible as not materialized (
             select slug, title, summary, section, topic, cover_url, cover_alt, cover_credit, video_url,
               sources, locations, author_name, published_at, updated_at, body
             from blog.posts where status = 'published'
               and ($1 = '' or section = $1) and ($2 = '' or topic = $2)
               and (not $6::boolean or section <> 'news')
               and ($7 = '' or exists (
                 select 1 from jsonb_array_elements(locations) as place_item(value)
                  where ${verifiedPlace} and ${placeMatch}
               ))
           ), matches as materialized (
             select ${fields}, ts_rank_cd(${vector}, search_query.terms)
               + case when to_tsvector('english', coalesce(title, '')) @@ search_query.terms then 1.0 else 0 end as score
             from eligible cross join search_query
             where querytree(search_query.terms) not in ('', 'T') and ${vector} @@ search_query.terms
           ), results as (
             select * from matches
             union all
             select ${fields}, 0::real as score from eligible
              where not exists (select 1 from matches)
                and (strpos(lower(concat_ws(' ', title, summary, topic)), lower($3)) > 0
                  or ($3 ~ '^[[:alnum:] ]{3,100}$' and not exists (
                    select 1 from unnest(string_to_array(lower($3), ' ')) as word
                    where strpos(lower(concat_ws(' ', title, topic, summary)), word) = 0
                  )))
           )
           select slug, title, summary, section, topic, cover_url, cover_alt, cover_credit, video_url,
             sources, locations, author_name, published_at, updated_at
           from results order by score desc, published_at desc, slug limit $4 offset $5`,
          [section, topic, search, limit, offset, blogOnly, place]);
        return result.rows;
      }
      const result = await pool.query(
        `select slug, title, summary, section, topic, cover_url, cover_alt, cover_credit, video_url, sources, locations, author_name, published_at, updated_at
         from blog.posts where status = 'published'
           and ($1 = '' or section = $1) and ($2 = '' or topic = $2)
           and ($3 = '' or strpos(lower(concat_ws(' ', title, summary, topic)), lower($3)) > 0)
           and (not $6::boolean or section <> 'news')
           and ($7 = '' or exists (
             select 1 from jsonb_array_elements(locations) as place_item(value)
              where ${verifiedPlace} and ${placeMatch}
           ))
         order by published_at desc, slug limit $4 offset $5`, [section, topic, search, limit, offset, blogOnly, place]);
      return result.rows;
    },
    async recordWebVital({ metric, page, device, bucket }) {
      if (!pool) return false;
      await pool.query(`insert into blog.web_vital_histogram (day, metric, page, device, bucket, samples)
        values ((now() at time zone 'UTC')::date, $1, $2, $3, $4, 1)
        on conflict (day, metric, page, device, bucket)
        do update set samples = blog.web_vital_histogram.samples + 1`, [metric, page, device, bucket]);
      return true;
    },
    async readership(slug) {
      if (!pool) return { views: 0, likes: 0 };
      return (await pool.query('select views, likes from blog.article_readership where slug = $1', [slug])).rows[0];
    },
    async recordReadership(slug, viewer, reader) {
      if (!pool) return false;
      return (await pool.query('select blog.record_readership($1, $2, $3) as recorded', [slug, viewer, reader])).rows[0].recorded;
    },
    async popularArticles(kind) {
      if (!pool) return [];
      const order = {
        trending: '(r.recent_views + 4 * r.recent_likes) / power(1 + extract(epoch from now() - least(p.published_at, now())) / 86400, 0.65)',
        popular: 'r.views',
        liked: 'r.likes',
      }[kind];
      if (!order) return [];
      const filter = { trending: "p.section = 'news' and p.published_at >= now() - interval '7 days' and r.recent_views + r.recent_likes > 0",
        popular: "p.section <> 'news' and r.views > 0", liked: "p.section <> 'news' and r.likes > 0" }[kind];
      return (await pool.query(`select p.slug, p.title, p.summary, p.section, p.topic, p.cover_url, p.cover_alt, p.cover_credit,
        p.published_at, r.views, r.likes
        from blog.posts p join blog.article_readership r using (slug)
        where p.status = 'published' and ${filter}
        order by ${order} desc, p.published_at desc, p.slug limit 3`)).rows;
    },
    async publicTopics() {
      if (!pool) {
        const groups = new Map();
        for (const article of demoArticles) {
          if (!validTopic(article.section, article.topic)) continue;
          const key = JSON.stringify([article.section, article.topic]);
          const group = groups.get(key) ?? { section: article.section, topic: article.topic, article_count: 0 };
          group.article_count++;
          groups.set(key, group);
        }
        return [...groups.values()].filter((group) => group.article_count >= minimumIndexedTopicArticles);
      }
      const { rows } = await pool.query(`select section, topic, count(*)::int as article_count, max(updated_at) as updated_at
        from blog.posts where status = 'published' and topic is not null
        group by section, topic having count(*) >= $1 order by section, topic limit 1000`, [minimumIndexedTopicArticles]);
      return rows.filter(({ section, topic }) => validTopic(section, topic));
    },
    async publicBylines() {
      if (!pool) return [...new Set(demoArticles.map((article) => article.author_name))].filter(validByline)
        .map((name) => ({ name }));
      const { rows } = await pool.query(`select author_name as name, max(updated_at) as updated_at
        from blog.posts where status = 'published' group by author_name order by author_name limit 1000`);
      return rows.filter((row) => validByline(row.name));
    },
    async articlesByByline(name, { limit = 12, offset = 0 } = {}) {
      if (!pool) return demoArticles.filter((article) => article.author_name === name).slice(offset, offset + limit);
      return (await pool.query(`select slug, title, summary, section, topic, cover_url, cover_alt, cover_credit,
        video_url, sources, locations, author_name, published_at, updated_at
        from blog.posts where status = 'published' and author_name = $1
        order by published_at desc, slug limit $2 offset $3`, [name, limit, offset])).rows;
    },
    async article(slug) {
      if (!pool) return demoArticles.find((article) => article.slug === slug);
      const result = await pool.query(
        `select slug, title, summary, section, topic, body, cover_url, cover_alt, cover_credit, video_url, video_captions,
          transcript, sources, locations, related_slugs, author_name, published_at, updated_at
         from blog.posts where status = 'published' and slug = $1`, [slug]);
      return result.rows[0];
    },
    async articlePreview(slug) {
      if (!pool) {
        const article = demoArticles.find((item) => item.slug === slug);
        return article ? { slug: article.slug, title: article.title, summary: article.summary } : null;
      }
      return (await pool.query(`select slug, title, summary from blog.posts
        where status = 'published' and slug = $1`, [slug])).rows[0] ?? null;
    },
    async related(article, section = null) {
      if (!pool) return demoArticles.filter((item) => item.slug !== article.slug &&
        (!section || item.section === section) &&
        (item.topic === article.topic || article.related_slugs?.includes(item.slug) || item.related_slugs?.includes(article.slug))).slice(0, 5);
      const relatedVector = "to_tsvector('english'::regconfig, coalesce(title, '') || ' ' || coalesce(topic, '') || ' ' || coalesce(summary, ''))";
      const result = await pool.query(
        `with candidates as (
           select slug from blog.posts where status = 'published' and slug = any($2::text[])
           union
           select slug from blog.posts where status = 'published' and related_slugs @> array[$1::text]
           union
           select slug from blog.posts where status = 'published' and topic <> '' and topic = $3
           union
           select slug from blog.posts where status = 'published'
             and ${relatedVector} @@ websearch_to_tsquery('english', $4::text)
         ), matches as (
           select slug, title, section, topic, summary, cover_url, cover_alt, cover_credit,
             slug = any($2::text[]) as links_from_here,
             $1 = any(related_slugs) as links_here,
             topic <> '' and topic = $3 as same_topic,
             ts_rank_cd(${relatedVector}, websearch_to_tsquery('english', $4::text)) as relevance
           from blog.posts join candidates using (slug)
           where status = 'published' and slug <> $1 and ($5::text is null or section = $5)
         )
         select slug, title, section, topic, summary, cover_url, cover_alt, cover_credit,
           case when links_from_here then 'Linked from this article'
                when links_here then 'Links to this article'
                when same_topic then 'Same topic'
                else 'Shared article terms' end as connection_reason
         from matches
         where links_from_here or links_here or same_topic or relevance > 0
         order by links_from_here desc, links_here desc, same_topic desc, relevance desc, title, slug
         limit 6`, [article.slug, article.related_slugs ?? [], article.topic, connectionSearchText(article), section]);
      return result.rows;
    },
    async connectionCandidates(article) {
      const source = !pool ? demoArticles.map(withDefinition) : (await connectionCatalog()).filter((item) => item.slug !== article.slug).slice(0, 5000);
      const seen = new Map();
      for (const candidate of source) {
        if (candidate.slug === article.slug) continue;
        const { term } = candidate;
        if (!term) continue;
        seen.set(term, seen.has(term) ? null : candidate);
      }
      const body = article.body ?? '';
      // Unicode /iu also folds long s and Kelvin sign to ASCII letters.
      const lowercaseBody = foldTopic(body);
      return [...seen].filter(([term, candidate]) => candidate &&
        (!/^[\x00-\x7f]*$/.test(term) || lowercaseBody.includes(term)) && topicMatches(body, term))
        .map(([, candidate]) => candidate)
        .sort((a, b) => b.termLength - a.termLength)
        .slice(0, 200)
        .map(({ slug, title }) => ({ slug, title }));
    },
    async sitemap() {
      if (!pool) return demoArticles;
      return (await pool.query("select slug, updated_at from blog.posts where status = 'published' order by slug limit 49990")).rows;
    },
    async sitemapInventory() {
      if (!pool) return { articles: demoArticles.length,
        authors: new Set(demoArticles.map((item) => item.author_name)).size,
        topics: new Set(demoArticles.filter((item) => validTopic(item.section, item.topic))
          .map((item) => JSON.stringify([item.section, item.topic]))).size };
      const { rows: [row] } = await pool.query(`select
        (select count(*) from blog.posts where status = 'published') as articles,
        (select count(distinct author_name) from blog.posts where status = 'published') as authors,
        (select count(*) from (select section, topic from blog.posts where status = 'published' and topic is not null
          group by section, topic having count(*) >= $1) as topic_groups) as topics`, [minimumIndexedTopicArticles]);
      return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
    },
    async sitemapPage(kind, page) {
      if (!['articles', 'authors', 'topics'].includes(kind) || !Number.isSafeInteger(page) || page < 1) {
        throw new Error('Invalid sitemap page.');
      }
      if (!pool) return [];
      const offset = (page - 1) * sitemapShardSize;
      const queries = {
        articles: `select slug, updated_at from blog.posts where status = 'published'
          order by slug limit $1 offset $2`,
        authors: `select author_name as name, max(updated_at) as updated_at from blog.posts where status = 'published'
          and author_name is not null group by author_name order by author_name limit $1 offset $2`,
        topics: `select section, topic, max(updated_at) as updated_at from blog.posts where status = 'published'
          and topic is not null group by section, topic having count(*) >= $3
          order by section, topic limit $1 offset $2`,
      };
      const { rows } = await pool.query(queries[kind],
        kind === 'topics' ? [sitemapShardSize, offset, minimumIndexedTopicArticles] : [sitemapShardSize, offset]);
      return rows.filter((row) => kind === 'articles' ? isSlug(row.slug)
        : kind === 'authors' ? validByline(row.name) : validTopic(row.section, row.topic));
    },
    async newsSitemapArticles() {
      if (!pool) return [];
      // Fetch only sitemap fields and the eligible window, avoiding full article metadata.
      return (await pool.query(`select slug, title, section, published_at from blog.posts
        where status = 'published' and section = 'news'
          and published_at >= now() - interval '48 hours' and published_at <= now()
        order by published_at desc, slug limit 1000`)).rows;
    },
    async membership(user) {
      return withIdentity(user, async (client) => (await client.query(
        'select name, role from blog.memberships where user_id = $1', [user.id])).rows[0]);
    },
    async join(user, name) {
      return withIdentity(user, (client) => client.query(
        'insert into blog.memberships (user_id, name) values ($1, $2) on conflict (user_id) do nothing', [user.id, name]));
    },
    async dashboard(user) {
      return withIdentity(user, async (client) => ({
        drafts: (await client.query("select id, title, section, updated_at from blog.posts where status = 'draft' order by updated_at desc limit 100")).rows,
        keys: (await client.query('select id, name, public_id, created_at, revoked_at from blog.api_keys where user_id = $1 order by created_at desc',
          [user.id])).rows,
      }));
    },
    async draft(user, id) {
      return withIdentity(user, async (client) => (await client.query(
        "select * from blog.posts where id = $1 and status = 'draft'", [id])).rows[0]);
    },
    async publishedForEditor(user, slug) {
      return withIdentity(user, async (client) => (await client.query(
        "select * from blog.posts where slug = $1 and status = 'published' and blog.is_editor()", [slug])).rows[0]);
    },
    async updatePublished(user, slug, article) {
      const fields = articleFields.map((field, index) => field + ' = $' + (index + 2));
      const values = articleFields.map((field) => jsonArticleFields.has(field) ? JSON.stringify(article[field]) : article[field]);
      const result = await withIdentity(user, async (client) => (await client.query(
        `update blog.posts set ${fields.join(', ')}, updated_at = now()
          where slug = $1 and status = 'published' and blog.is_editor() returning slug`,
        [slug, ...values])).rows[0]);
      if (result) invalidateCatalog();
      return result;
    },
    async submitFeedback(articleSlug, category, message) {
      if (!pool) return false;
      const result = await pool.query(
        'insert into blog.reader_feedback (article_slug, category, message) values ($1, $2, $3)',
        [articleSlug, category, message]);
      return result.rowCount === 1;
    },
    async saveDraft(user, member, article, id, publish = false) {
      const saved = await withIdentity(user, async (client) => {
        if (!id) return createDraft(client, { id: user.id, name: member.name }, article);
        const fields = articleFields.map((field, index) => field + ' = $' + (index + 2));
        const values = articleFields.map((field) => jsonArticleFields.has(field) ? JSON.stringify(article[field]) : article[field]);
        if (publish) fields.push("status = 'published'", 'published_at = now()');
        const result = await client.query(`update blog.posts set ${fields.join(', ')}, updated_at = now()
          where id = $1 and status = 'draft' returning id, slug`, [id, ...values]);
        return result.rows[0];
      });
      if (saved && publish && id) invalidateCatalog();
      return saved;
    },
    async createKey(user, name) {
      const secret = 'ob_' + randomBytes(32).toString('base64url');
      await withIdentity(user, (client) => client.query(
        'insert into blog.api_keys (user_id, name, secret_hash, public_id) values ($1, $2, $3, $4)',
        [user.id, name, hashKey(secret), secret.slice(0, 12)]));
      return secret;
    },
    async revokeKey(user, id) {
      return withIdentity(user, async (client) => (await client.query(
        'update blog.api_keys set revoked_at = now() where id = $1 returning id', [id])).rowCount > 0);
    },
    async submitFromAgent(secret, article, idempotencyKey) {
      return withIdentity(null, async (client) => {
        const identity = (await client.query('select * from blog.owner_for_agent_key($1)', [hashKey(secret)])).rows[0];
        if (!identity) return null;
        await client.query("select set_config('openblog.user_id', $1, true)", [identity.user_id]);
        return createDraft(client, { id: identity.user_id, name: identity.author_name, keyId: identity.key_id }, article, idempotencyKey);
      });
    },
    async publishFromAgent(secret, draftId) {
      if (!pool) return null;
      let published;
      try {
        published = await withIdentity(null, async (client) => (await client.query(
          'select * from blog.publish_agent_draft($1, $2)', [hashKey(secret), draftId])).rows[0] ?? null);
      } catch (error) { agentEditorialError(error, 'publishing'); }
      if (published) invalidateCatalog();
      return published;
    },
    async updateAgentCover(secret, slug, cover) {
      if (!pool) return null;
      return withIdentity(null, async (client) => (await client.query(
        'select * from blog.update_agent_cover($1, $2, $3, $4, $5::jsonb)',
        [hashKey(secret), slug, cover.cover_url, cover.cover_alt, JSON.stringify(cover.cover_credit)])).rows[0] ?? null);
    },
    async agentDraftUploadTarget(secret, slug) {
      if (!pool) return null;
      return withIdentity(null, async (client) => {
        const identity = (await client.query('select * from blog.owner_for_agent_key($1)', [hashKey(secret)])).rows[0];
        if (!identity) return null;
        await client.query("select set_config('openblog.user_id', $1, true)", [identity.user_id]);
        const target = await client.query(
          "select 1 from blog.posts where slug = $1 and status = 'draft' and agent_key_id = $2",
          [slug, identity.key_id]);
        return target.rowCount ? 'draft' : null;
      });
    },
    async attachAgentDraftCover(secret, slug, cover) {
      if (!pool) return null;
      return (await pool.query('select * from blog.attach_agent_draft_cover($1::text, $2::text, $3::text, $4::text, $5::jsonb)',
        [hashKey(secret), slug, cover.cover_url, cover.cover_alt, JSON.stringify(cover.cover_credit)])).rows[0] ?? null;
    },
    async agentKeyAccess(secret) {
      if (!pool) return null;
      return (await pool.query('select * from blog.agent_key_access($1)', [hashKey(secret)])).rows[0] ?? null;
    },
    async updateAgentArticle(secret, slug, patch) {
      if (!pool) return null;
      try {
        return (await pool.query('select * from blog.update_agent_article_with_locations($1, $2, $3::jsonb)',
          [hashKey(secret), slug, JSON.stringify(patch)])).rows[0] ?? null;
      } catch (error) { agentEditorialError(error, 'updating'); }
    },
    async checkAgentArticle(secret, slug, title) {
      if (!pool) return null;
      return (await pool.query('select * from blog.check_agent_article($1, $2, $3)',
        [hashKey(secret), slug, title])).rows[0] ?? null;
    },
    async recordAgentTokenUsage(secret, usage) {
      if (!pool) return false;
      const result = await pool.query('select blog.record_agent_token_usage($1, $2, $3, $4, $5) as recorded',
        [hashKey(secret), usage.request_id, usage.model, usage.input_tokens, usage.output_tokens]);
      return result.rows[0]?.recorded === true;
    },
    async agentTokenStats(secret) {
      if (!pool) return null;
      return (await pool.query('select * from blog.agent_token_stats($1)', [hashKey(secret)])).rows[0] ?? null;
    },
  };
}
