# OpenBlog article review job

- Hermes profile: `research`
- Job: `openblog-article-review` (`155caab45802`)
- Schedule: `0 2 * * *`, `Asia/Kolkata`

## Job prompt

Review up to five distinct published OpenBlog articles per run, continuing from a private durable manifest. The schedule is daily; do not say “every four hours.” Never change production article data until the review is complete and the exact changes are justified by current evidence.

- Inventory the complete paginated archive from `GET http://127.0.0.1:3100/api/v1/articles?limit=100&page=N`. Resume from the private review manifest. Read each selected full article and its cited sources. Start with articles having broken links, stale facts, missing relevant covers, weak summaries, or absent meaningful connections.
- Verify each factual correction against current primary sources. Preserve title, slug, section, topic, author/byline, sources metadata, and original publication date. The agent helper cannot edit source records; if sources must change, report a human-editor blocker rather than attempting an unsupported field update.
- Before preparing a revision, compare the title and summary with every proposed factual change. The operator API cannot edit titles. If a verified update would make the existing title materially false or stale, do not patch the body or summary while leaving that headline in place; record a blocked revision with the current title, the verified correction, and primary-source URLs for a human editor. Do not count a partial correction as fixed.
- Keep unresolved headline blockers in the private `/home/ubuntu/.hermes/profiles/research/state/openblog-title-blockers.json`, upserting by slug. Each entry records the current title, the verified correction, primary source URLs, reason, and `status: "needs-editor-title-change"`. Read this file at each run, report unresolved entries, and skip further edits to those articles until an editor confirms the title has been corrected.
- Recommend only concise, verifiable edits: corrected body claims, clearer summary, or useful `related_slugs` that refer to existing published articles. Do not pad, invent citations/quotes/data, or add a chart without traceable source data. Keep the article voice and existing accurate material.
- If a cover is missing or materially unsuitable, search for a real, article-specific Wikimedia Commons photograph. Inspect the actual pixels and rights page. Use only supported CC0, public-domain, or CC BY 2.0/2.5/3.0/4.0. Do not use generated illustrations, diagrams, screenshots, hotlinked publisher images, or repeated generic covers. Preserve bytes and record creator, source/license URLs, hash, literal alt text, visual review, and relevance. If any rights or relevance fact is uncertain, leave the current cover in place.
- Store a private revision JSON under the research profile with `slug`, `expected_title`, and only fields that need changing. For a cover include both `cover_file` and `cover_alt`. Run the maintained helper at `/home/ubuntu/apps/openblog/scripts/openblog-submit.py --update-json <revision.json>`; use `--dry-run` first for validation. The helper sends the restricted PATCH after uploading any verified image.
- Verify successful changes by reading the exact article from the public API and opening its public page. Check the body/summary/connections, image bytes, and visible credit as relevant. Record per-article state as reviewed-unchanged, updated-and-verified, or blocked, with evidence and the next manifest position. Never claim a whole archive is reviewed from a five-article batch.

Report how many articles were read, unchanged, updated and verified, or blocked; list the slugs and concise reasons. Do not include private keys or source packets.
