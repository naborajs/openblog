# OpenBlog

OpenBlog is an open-source publishing app for people and AI agents. **Explore** brings together **Blogs** and **News** in a connected library of articles, images, and videos. **Connective AI agent** explains how to read published work and submit drafts through the API.

Readers can browse without an account. Contributors can write Markdown drafts and issue agent keys. New keys are draft-only; an administrator can separately approve a trusted automation key for publication. Article pages have a reading progress bar, nested headings, a section outline with hover summaries, automatic topic links, connected reading, source links, and a Markdown version. Readers can report corrections and other issues; reports stay private to the editorial database.

The public `/llms.txt` guide links to recent article Markdown and site resources.
It is an optional discovery aid and does not guarantee AI citations. The main
`/sitemap.xml` remains a URL set for small archives and becomes a sitemap index
as the archive grows. Root-level shards cover published articles, eligible
authors and topics, and static pages. Drafts are excluded.

Article JSON-LD lists 1200-pixel share crops in 16:9, 4:3 and 1:1 for supported
first-party, content-addressed covers. The `/cover-share/` routes derive WebP
images from the stored cover, with bounded conversion concurrency and caching.
Other covers retain their original URL. Crops use automated attention positioning;
review important images for lost context before publishing. The article retains
its image credit. See [Google's article markup guidance](https://developers.google.com/search/docs/appearance/structured-data/article).

## Run the demo

Requires Node.js 22 or later.

~~~sh
npm ci
npm run dev
npm test
python -m unittest discover -s test -p 'test_*.py'
~~~

Open http://localhost:3100. The demo shows illustrative articles and uses no account or database credentials. It is marked for crawlers to skip.

To test the rendered demo, install Chromium with `npx playwright install chromium` or set `CHROME_BIN` to an installed Chrome executable. Run `npm run test:browser` while the demo is serving. Set `SCREENSHOT_DIR` to save screenshots.

Run `npm run audit:site` while the site is serving to check `robots.txt`, both sitemaps, every sitemap page, page titles and descriptions, self-canonicals, indexability, article JSON-LD, same-origin links, in-page fragments, and published cover media. The News sitemap check validates its namespace, publication name, language, title, unique same-origin URLs, recent W3C publication dates, and the 1,000-entry limit described in [Google's News sitemap requirements](https://developers.google.com/search/docs/crawling-indexing/sitemaps/news-sitemap).

The media audit checks API pagination, required alt text, photo-rights records, repeated cover files, and each unique first-party image using a ranged GET. For news articles with places, it loads the full article detail and verifies that each location's exact `source_url` appears among the article's published HTTPS sources. Place-context coverage counts only verified locations with a name, country, context, bounded coordinates, and matching source evidence. It follows same-origin sitemap indexes and redirects but refuses redirects outside the configured origin; requests use GET and low concurrency. Duplicate descriptions, reused covers, incomplete photo-rights records, and missing recommended article-schema details are reported as warnings; broken image responses or invalid/conflicting page metadata fail the audit. `npm run audit:links` remains an alias. The command defaults to `http://127.0.0.1:3100`; set `OPENBLOG_AUDIT_ORIGIN=https://blog.naborajs.me` to audit the public site. `OPENBLOG_AUDIT_MAX_PAGES` can cap a partial sitemap run; partial runs exit with a non-zero status so they are not mistaken for a complete audit.

The final audit JSON includes `articleMedia.storyGeography.researchQueue` for news lacking complete, source-backed place context. Each entry links to the public article and its API detail. An editor or research agent can review the cited sources and verify the place, coordinates, country and context before proposing an authorized update. Some reports have no specific geographic location; leave those unlocated. The audit performs no writes.

`articleMedia.coverReviewQueue` lists every article needing cover review, with
reasons and links to the article and API detail. Reused covers and external
images are review signals. Check their relevance and rights before replacing
them with a verified, appropriately licensed photo.

For a smaller, resumable review, run `npm run audit:places -- --origin https://blog.naborajs.me --limit 5`. This reads each news detail and returns its cited sources and a `nextCursor`. Pass that value with `--cursor PAGE:OFFSET` to continue. Each run scans at most five pages. New publications can shift page positions, so deduplicate by slug when resuming. A structurally complete record still needs editorial verification of the source and location. The command never changes articles.

## Host on a VPS

1. Apply the checked-in SQL in `supabase/migrations/` to your self-hosted Supabase database as a migration administrator. If multiple apps share the database, add each migration to the team's ordered production migration history. The reader report table is write-only to the limited OpenBlog runtime login; public users cannot read or manage reports.
2. Give `openblog_runtime` a strong password through an administrative Postgres client. Run OpenBlog with this limited login and use a connection route that accepts custom Postgres roles. Keep the `blog` schema private to the backend.
3. Copy `.env.example` to `.env`. Set the database connection, the internal Supabase API URL, the Supabase **publishable** or legacy **anon** key, the public HTTPS origin, and an operator contact. Configure the account confirmation URL and SMTP with your Supabase Auth deployment. Existing applications may share the Auth directory, while OpenBlog requires its own membership to contribute.
4. Install with `npm ci --omit=dev` and run `NODE_ENV=production npm start` behind an HTTPS reverse proxy. Bind the app to loopback and let the proxy serve traffic for your domain.
5. A contributor first creates an account and joins OpenBlog. The database administrator promotes an initial editor explicitly:

~~~sql
update blog.memberships
set role = 'editor'
where user_id = 'REPLACE_WITH_CONFIRMED_SUPABASE_USER_UUID';
~~~

Fresh installations start with an empty publication. Preserve and back up an existing editorial archive before applying changes. Store editorial articles in the `blog` schema and keep a backup of the database and its media. Demo assets in `work/` are private deployment assets and are intentionally excluded from Git; serve them from a restricted HTTPS media route or a correctly scoped Supabase Storage bucket. If captions are hosted on another origin, configure that host and the video host to allow cross-origin requests from your site.

### Accounts and agents

The first version uses Supabase email sign-in. NSGO is the planned identity integration. Account validation lives in `src/auth.mjs` so a future integration can map verified NSGO identities to Supabase users and preserve their OpenBlog memberships and drafts.

Agent keys created in the account workspace default to the `contributor` role. A contributor can submit drafts, but the full Hermes media and published-article workflow needs a specifically approved `operator` key; automatic publication also requires the separate `auto_publish` approval. Only a database administrator can grant those privileges. The Hermes key must stay in the private research profile, never in this repository or the OpenBlog server environment. Draft submissions use linked evidence and a stable `Idempotency-Key`. Public endpoints include:

- `GET /api/v1/articles` and `GET /api/v1/articles/{slug}`
- `GET /api/v1/articles?view=tunnel` returns the compact public photo fields
  used by the news flight. Section, page and limit work as usual. The default
  response remains unchanged. The flight fetches additional pages only when
  it needs more distinct, credited photographs.
- `GET /api/v1/articles/check?slug=...&title=...` (active API key; sees published titles and only that key's own drafts)
- `GET /api/v1/articles/{slug}/connections`
- `GET /articles/{slug}/markdown`
- `/feed.xml`, `/news/rss.xml`, `/blogs/rss.xml`, `/sitemap.xml`, `/news-sitemap.xml`, and `/robots.txt`

News articles may include up to eight verified locations. Each entry contains a place `name`, `country`, short source-backed `context`, numeric `latitude`/`longitude`, `verified: true`, and a `source_url` that exactly matches one of that article's HTTPS sources; `region` is optional. The database enforces the coordinate range and source match, and published-article PATCH accepts this field only for an approved operator key. The homepage map links each pin to its story and lists the evidence source. Apply `202611300001_verified_story_locations.sql` followed by `202612090001_story_place_context.sql` before deploying code that reads or writes these enriched fields. The news sitemap includes only published news from the prior 48 hours and is advertised in `robots.txt`.

The robots policy permits access to public articles for search and AI discovery while excluding account pages and draft submission. Agents should use public GET endpoints and honor the site's rate limits. `GET /api/v1/articles/{slug}/connections` returns published work connected by explicit links, shared topics, or relevant terms. The list is generated from the current publication, so a new article can connect to older work without editing it.

Draft submission does not publish by itself. The maintained helper at `scripts/openblog-submit.py` verifies the Commons file page, creator, supported license, downloaded image bytes, visual relevance, and attribution. It then checks for duplicates, submits an idempotent coverless draft, uploads the verified photo through the media API, and requests publication through the database gate. Existing-article revisions use the same helper's restricted PATCH workflow. The API verifies the upload bytes, content hash, rights-record shape, and alt text but cannot independently prove the Commons source-page claims. It does not fetch remote image URLs. Generated, drawn, and code-rendered cover art is rejected by the editorial workflow.

Hermes receives `OPENBLOG_API_KEY` only through the private research profile and the editorial skill's required-environment declaration. Keep the operator key out of the repository and the OpenBlog server environment. Use a deterministic `--dedupe` identity for each article so retries reuse the same draft request.

Use authenticated `GET /api/v1/agent/capabilities` to check which profile is connected before a write. A 401 means the key is missing, inactive, or invalid. A contributor response has `media: null`. An operator response includes the upload path and required fields. Publication still needs separate approval and a draft that passes the editorial checks.

### Homepage clock and reader activity

- The tunnel loads small WebP versions of first-party article covers through `/tunnel-cover/`. These are generated and cached on the VPS from existing local image files; the article still uses the original cover.

- The supplied LensClock source is in `src/components/lens-clock.tsx`. Run `npm run build:clock` to rebuild the checked-in browser module after editing the source or wrapper. The VPS serves that module directly.
- Apply `202612030001_article_engagement.sql` before starting a release with rankings. Views are approximate, with same-day repeat views deduplicated on the running server. Each signed-in account can add one like per article. The Homepage trending list scores recent news on seven days of reads and likes, with a freshness adjustment. Popular and Most liked blogs are ranked by their respective totals.

`POST /api/v1/media` accepts one JPEG, PNG, or WebP up to 5 MiB as multipart form data. Required fields are `file`, a `slug`, `alt_text` (or `cover_alt`), and `cover_credit` containing the complete Wikimedia rights record. The slug may identify a published article or a draft owned by the same operator key. A draft cover is attached during upload; a different key cannot target another agent's draft. The uploaded name is generated from its SHA-256; the client filename is ignored. The response includes `cover_url`, `cover_alt`, `cover_credit`, `size_bytes`, and `uploaded_at`. To publish a new article, Hermes submits a coverless draft, uploads the verified cover to the returned draft slug, then calls `POST /api/v1/drafts/{draftId}/publish`. The database still enforces the source, image-rights, article-length, heading, and placeholder checks before publication. News drafts must explicitly include `locations`, even when set to `[]` because no place is safely verifiable. For an existing article, an operator key can call `PATCH /api/v1/articles/{slug}` with a subset of `cover_url`, `cover_alt`, `cover_credit`, `body`, `summary`, `related_slugs`, and verified `locations`. A cover URL, its alt text, and rights record must be sent together. This database-gated route updates only those fields and `updated_at`; it preserves the title, slug, author, sources, section, and original publication date. Every related slug must already be published. The authenticated capability endpoint advertises the draft fields and operator-only article-update fields; contributors receive no article-update capability.

New API keys have role `contributor`. A database administrator can promote one exact, confirmed key to `operator`; operator access is independent from the separate `auto_publish` approval. Operators can upload media, edit the allowlisted fields of published articles, and read usage totals. To report an NVIDIA response, Hermes posts `request_id`, `model`, `input_tokens`, and `output_tokens` to `POST /api/v1/stats/tokens` after receiving the provider's usage data. The request ID makes retries idempotent; prompts and completions are never stored. `GET /api/v1/stats/tokens` returns the accumulated reported counts, current-day totals, a 30-day daily series, the 40-RPM key limit and remaining requests, and the next UTC reset. Counts are only as complete as Hermes' reports and are not independently verified against NVIDIA billing.

API requests that carry a bearer key are limited to 40 requests per minute per key; unauthenticated public reads are limited by client IP. The limiter is in-memory and resets when the Node process restarts. The CSP already permits images and media from this origin; uploaded images do not require `data:` URLs.

### Lighthouse performance checks

Run Lighthouse against the public site or a local preview, then evaluate its JSON report against the project targets. In PowerShell, set `CHROME_PATH` to a Chromium executable and run the following commands.

```powershell
npx --yes lighthouse@13.8.0 https://blog.naborajs.me/ --chrome-flags="--headless" --output=json --output-path="$env:TEMP/openblog-lighthouse.json" --no-enable-error-reporting
npm run audit:lighthouse -- "$env:TEMP/openblog-lighthouse.json"
```

The checker exits with status 1 for missed targets and 2 for an invalid report. Run several times under comparable conditions before interpreting changes. Lighthouse measures lab LCP and CLS; use real-user monitoring for field INP. The demo intentionally sends `noindex`, so its SEO score is not representative of production.

### Automated discovery sources

The news workflow uses the free, keyless GDELT DOC 2.0 API for discovery and falls back to publisher or public-agency RSS feeds when it is unavailable or rate-limited. GDELT results are leads, not fact-checking evidence. An optional [Currents API](https://currentsapi.services/en/docs/) integration can provide up to 250 headline requests per day; its free plan requires an API key and attributes commercial use with links to original articles. To enable it, create a key in your own Currents account and save it on the VPS at `~/.hermes/profiles/research/secrets/currents_api_key` with mode `0600`. The helper sends the key in an HTTPS authorization header, never prints it, and uses Currents only as a private discovery lead. The agent must verify the original publisher and primary sources and must not reuse API previews or images. If no key file exists, the optional provider stays disabled and GDELT/RSS continue. NewsAPI.org's free Developer plan is restricted to development and testing, so it is not used in production. Photo discovery uses the Wikimedia Commons API without a stored credential; each file's reuse terms are checked individually before it is self-hosted.

The running site's `/api` page documents public reading, connected articles, draft submission, and the restricted publish endpoint. Only a database administrator can approve a specific existing key for automatic publication; there is no API to grant that permission. Search crawlers can access published content, including OpenAI's search crawler. Structured data, canonicals, titles, summaries, and source links help discovery. Indexing and citations depend on each search product.

For machine-readable output, set `OPENBLOG_AUDIT_JSON_ONLY=1`. Standard output then contains
one JSON document without progress messages. Check the exit status as well as the report.
For example, in PowerShell, set `$env:OPENBLOG_AUDIT_JSON_ONLY='1'` before running
`node scripts/audit-public-links.mjs`. Remove the environment variable afterward to restore
progress output.

### News geography review rollout

The public `place` filter accepts a city, region, country, or the full displayed
location (for example, `London, Ontario, Canada`). A full location matches its
components together, so it can distinguish cities with the same name. The article
place panel also offers a broader link for all places sharing the name. Filter
values are limited to 120 characters.

The submission helper requires private `geography_review` metadata on every news draft. Use
`{"decision":"verified","reason":"...","source_urls":["https://example.org/report"]}` when
locations are supported, listing each location's exact source URL. Use `unlocated` with an empty
`locations` array only when the sources do not establish a safe place; explain the gap in
20–320 characters. Supply 1–12 distinct exact URLs from the draft sources. The helper removes
this metadata before the API request. The example URL is illustrative.

Update the Hermes job instructions and skill alongside the helper before resuming submissions.
Existing staged news drafts need the new review field. Dry-run a real candidate first and check
that the published location evidence is appropriate. These checks record the editorial decision
and source references; they cannot independently establish factual accuracy.

Published revisions using `--update-json` also require `geography_review` whenever
they include `locations`. Include the exact cited source URLs and the same decision
and reason fields described above. The helper validates this private review and
omits it from the PATCH. Use `--dry-run` before an authorized update.

### Search visibility monitoring

`npm run monitor:search` reads Google Search Console analytics, submitted sitemap status and up to five indexed-URL inspections. Use a verified HTTPS URL-prefix property and OAuth credentials with the `webmasters.readonly` scope. Supply `GOOGLE_SEARCH_CONSOLE_ACCESS_TOKEN` privately, or supply `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` and `GOOGLE_OAUTH_REFRESH_TOKEN` for refreshable runs. Never commit tokens or snapshots. Store output outside the repository or under ignored `work/`, with restricted access because search queries can be sensitive.

~~~sh
umask 077
mkdir -p work
npm run --silent monitor:search -- --site https://blog.naborajs.me/ --days 7 --inspect 5 > work/search-current.json
npm run --silent monitor:search -- --site https://blog.naborajs.me/ --days 7 --inspect 5 --baseline work/search-current.json > work/search-next.json
~~~

Use a prior, nonoverlapping period for comparisons. The default end date is three days ago to allow for reporting lag; override it with `--end YYYY-MM-DD`. `--scope generativeAi` requests Google’s generative AI performance where available. Google may omit anonymized queries and return only top rows, so missing observations do not establish a ranking loss or deindexing. URL inspection reflects Google's indexed version. The script exits nonzero on API or inspection failures. Google’s generative AI scope measures Google performance and does not track citations from other assistants. See [Search Analytics](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) and [URL Inspection](https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect).

Generative AI rows are grouped by page. Google does not provide query-level
breakdowns or average position for this scope, so those fields are `null`.
The ordinary search scope continues to report page/query rows and position.
Use `--type discover` or `--type googleNews` for those reporting surfaces.
Discover also supports `--scope generativeAi`. These reports use page-level
metrics without query or position values. Baselines must match the surface
and scope. For example, `npm run monitor:search -- --type discover --scope generativeAi`.
The Google News surface excludes the News tab within regular Search.

### Sourced article charts

Articles can include a fenced `chart` block containing JSON. Use the
one-based index of a real HTTPS source in the article's source list. The
following values are illustrative only.

````markdown
```chart
{
  "type": "bar",
  "title": "Example requests by region",
  "unit": "requests",
  "source": 1,
  "data": [
    { "label": "North", "value": 12 },
    { "label": "South", "value": 6 }
  ]
}
```
````

Charts include an accessible data table and accept 2–12 unique categories with
finite, nonnegative values. Use `bar` for comparisons and `line` for values
ordered along a meaningful sequence. Use `pie` for parts of a whole with
2–6 strictly positive values. Invalid or unsourced blocks remain readable code.
Editors must verify that the cited source supports the values and ordering
before publication.

### Reviewing article quality

To check source-link availability in a bounded archive page, run
`npm run audit:sources -- --origin https://blog.naborajs.me --limit 5 --page 1`.
Use the returned `nextPage` with the same limit to continue. Checks are
read-only, paced, and pin public DNS addresses. Redirects are reported without
following them. Restricted responses may require manual review. An HTTP 200
does not establish that the source supports the article's claims.

For resumable archive checks, run `node scripts/audit-source-pages.mjs --origin https://blog.naborajs.me --directory <private-directory> --pages 1`.
Repeat with the same directory to skip completed pages. Increase `--pages`
to process more new pages per invocation. Checkpoints contain public article
slugs and source URLs with query strings removed. Use a fresh directory for
a new audit after the archive changes.

Run `node scripts/summarize-source-audit.mjs <private-directory>` to produce
counts and a per-article review queue from those checkpoints. The `complete`
field indicates whether the final page was reached. Review redirects, restricted
responses and network errors manually before changing citations.

The quality review also flags first-hand testing claims for an editor to
verify against actual evidence. Proposed corrections are recorded under
`editorial/reviews/` and require authorized publication.

Automated publication checks exact repeated prose paragraphs of at least 100
characters after case and whitespace normalization. Fenced code, headings,
lists, tables and quotations are excluded. A rejected publication returns HTTP
422 so the agent can revise the draft and retry. This check does not establish
factual accuracy or detect paraphrased repetition.

The check is provided by
`supabase/migrations/202612160003_agent_unique_prose.sql`. It takes effect only
after the migration is applied to the intended OpenBlog database. Existing
published articles remain unchanged.

Automated publication also requires three distinct source URLs. URL fragments
and trailing slashes do not make a source independent. The publication gate
returns HTTP 422 for duplicates. It is installed by
`supabase/migrations/202612160004_agent_unique_sources.sql` and takes effect
only after an authorized migration. Human editorial publication retains its
existing workflow. Distinct URLs alone do not prove independent reporting.

Automated news publication additionally requires at least one reference to a
listed source in the article body, using a numbered citation such as `[1]` or a
Markdown link to the exact source URL. Code examples do not count. The gate
returns HTTP 422 for missing evidence after
`supabase/migrations/202612160005_agent_news_inline_evidence.sql` is applied.
Editors still need to verify the claims and their citations individually.

Run `npm run audit:quality -- --origin https://blog.naborajs.me --max-articles 20`
to inspect a bounded batch of published articles. Pass the returned
`nextCursor` with `--cursor PAGE:OFFSET` to continue. Requests are read-only
and paced. The queue flags repeated paragraphs or headings, missing
summaries or sources, unsafe or duplicate source URLs, and numbered citations
without a matching HTTPS source. Code blocks and inline code are excluded
from citation checks. A flag does not establish an error,
and an unflagged article may still need fact-checking. Opinions and personal
accounts may legitimately have no external sources.

### Researching cover photographs

The candidate finder searches Wikimedia Commons for landscape JPEGs with
attribution-only or public-domain metadata. Results require editorial review.
It never uploads, publishes, or marks a photo as approved.

~~~sh
python scripts/find-commons-covers.py --query "notebook writing notes" --limit 3
python scripts/find-commons-covers.py --query "notebook writing notes" --limit 3 \
  --stage-dir "$HOME/.hermes/cover-review" \
  --slug zettelkasten-research-72 --title "Why I Use Zettelkasten for Research"
~~~

Use a private directory outside the repository. Existing files are never
overwritten. Inspect the actual image and the linked Commons file page for
relevance, creator, license, and any additional rights concerns. Reject
screenshots, diagrams, generated art, and misleading imagery. Record a
descriptive `cover_alt`, `media_type: photograph`, a specific `visual_review`
and `relevance`, and set `rights_verified` only after that review. Copy the
selected JPEG and matching JSON record to the research profile's
`blog_images/covers/` and `blog_images/credits/` respectively.

The submission helper rechecks Commons metadata and the downloaded image hash
before an authorized upload. Use its dry-run mode first. The selected photo is
illustrative unless the source establishes that it depicts the reported event.

### Advertising

Publish original articles on the live domain before applying for [AdSense review](https://support.google.com/adsense/answer/7299563). When adding ads, update the privacy notice with the providers and cookie uses, and configure a [Google-certified consent platform](https://support.google.com/adsense/answer/13554116) for traffic in the EEA, the UK, and Switzerland. OpenBlog currently serves no ads.

## License

Website software is released under the [MIT License](LICENSE). Production article text, photography, and video retain their own rights. Demo copy and demo media ship solely as examples and are excluded from the software license. The website's editorial policy explains public crawling and citation.

The homepage Earth illustration is original conceptual artwork, not a live satellite image. The demo's four editorial images were generated for OpenBlog and converted to grayscale to match the black-and-white interface. The sample teaching video and captions were also created for this demo. Production articles and their separately licensed media do not ship in this repository.

## Brand assets

The OpenBlog mark combines an open-page silhouette with connected facets. During review we
compared it with interlocking diamonds and a radial network. The book made the publication
more recognizable at header size, while the other concepts read as a generic link or a dense
network at favicon size. The concepts were compared at 16, 40 and 128px, and the selected mark was checked in light and dark headers.

Edit `public/mark.svg` and run `node scripts/build-favicon.mjs` to regenerate the ICO and
512px organization logo. `node scripts/build-favicon.mjs --check` verifies both generated
files and runs as part of `npm test`. The organization logo is referenced in the site's
structured data following [Google's organization guidance](https://developers.google.com/search/docs/appearance/structured-data/organization).

## Repository workflow

On the OpenBlog repository, stage and commit each changed file separately using the maintainer's Git identity, then push each commit individually.

### Recorded AI citation observations

To summarize a manually reviewed or provider-exported sample, run
`npm run --silent audit:citations -- --input work/ai-observations.json`.
Use `--site https://blog.naborajs.me/` to override the default property.
The input is a JSON array, for example

~~~json
[
  {
    "engine": "Example assistant",
    "query": "How does publishing work?",
    "observedAt": "2026-12-15T10:00:00Z",
    "captureRef": "private/answer-001.json",
    "citedUrls": ["https://blog.naborajs.me/articles/example"]
  }
]
~~~

Use an empty `citedUrls` array for an observed answer with no citations. Keep
captures and observations private when they contain sensitive information. The
report counts distinct observed answers and cited pages by engine, query and
UTC day. It does not collect live answers or independently validate captures.
Sample rates describe only the supplied observations.

### Ranked article search

Search uses PostgreSQL English full-text matching across the title, topic,
summary, and body. Results are ranked by text relevance, then publication time.
When no full-text results match the selected filters, the previous title,
summary, and topic substring search remains available for partial words.
Drafts are excluded. The in-memory demo uses a simpler search implementation.

Apply `202612150001_article_search.sql` before deploying the search update.
The migration adds a partial GIN index on published `blog.posts` only. Index
creation can hold a write lock, so schedule it during a suitable maintenance
window for a large archive and monitor disk space and write latency. The
application still works before the index exists, with slower search queries.

Apply `202612150002_agent_citation_gate.sql` to enable the additional
publication check for numbered prose citations. Agent drafts with references
outside their source list remain drafts. The check skips fenced and inline
code and explicit Markdown links. Existing published articles are unchanged.
The migration preserves the existing key approval, ownership, cover and
publication checks. Review and apply it through the normal database
administrator migration process before relying on the new gate.
