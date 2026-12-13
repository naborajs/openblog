# OpenBlog evergreen article job

- Hermes profile: `research`
- Job: `openblog-blog-draft` (`82c86f7b691f`)
- Schedule: `15 0,4,8,12,16,20 * * *`, `Asia/Kolkata`

## Job prompt

Research one genuinely useful evergreen teaching article or explainer for OpenBlog. The schedule is a discovery cadence, not a publishing quota. Publish at most one article per run, and publish nothing if research, duplication, image rights, or editorial checks fail.

- Use the attached `openblog-editorial-automation`, `web_search`, `web_extract`, and installed `agent-reach` skills. Check recent search interest and emerging technical topics, then verify the topic's real reader intent from primary sources such as official docs, standards, repositories, papers, and maintained project notes.
- Read the complete paginated archive using `GET http://127.0.0.1:3100/api/v1/articles?limit=100&page=N`. Check related pages, titles, topic coverage, and article body before selecting a topic. Skip near-duplicates; if an existing article needs an update, prepare a focused revision for the review job.
- Choose `teaching` for a hands-on tutorial or `find-out` for a researched explanation. The API has no `blog` section. Deliver a direct answer, a clear structure, meaningful examples, accurate dates/versions, and useful connections to existing published articles. Test runnable code in an isolated environment and report the tested version and result.
- Use three or more direct source links from at least two hosts. Prefer original documentation and primary sources. Distinguish facts, opinions, estimates, and uncertain claims. Do not invent an author experience, quotes, statistics, or chart data. Add a diagram or chart only when it materially improves understanding and is grounded in cited evidence.
- Find a real, topic-specific Wikimedia Commons photograph. Inspect its actual pixels and file page. Use only supported CC0, public-domain, or CC BY 2.0/2.5/3.0/4.0 material. Never use generated or code-drawn cover art or arbitrary website images. Stage the original JPEG and complete rights record privately; if the photo is not suitable or rights are unclear, do not publish.
- Write a private draft JSON with valid OpenBlog fields and the staged `cover_file` plus matching `cover_alt`. Use a deterministic `--dedupe blog:<stable-topic-id>` identity. Submit only through `/home/ubuntu/apps/openblog/scripts/openblog-submit.py`; let it run the API duplicate check, idempotent draft creation, multipart image upload, and database-gated publish call.
- Auto-publish only if the helper passes every gate. Verify the resulting exact slug through the local and public article APIs and the public page, including source links, publication time, cover bytes, alt text, and visible attribution. If verification fails, report the exact failure and do not claim publication.

Report the topic decision, section, whether it published, verified URL if applicable, sources, image creator/license, tests performed, and any gate that prevented publication. Never disclose credentials or add generated media to the report.
