# Public archive audit — 16 December 2026

The read-only audit of `https://blog.naborajs.me` completed with a full article inventory. The public site can change during a scan. This report describes the deployed site, whose code differs from the feature branch.

## Results

- 408 sitemap URLs, 407 HTML pages retrieved and 407 SEO pages checked. One article request timed out. A separate recheck returned HTTP 200, so the timeout did not establish a broken page.
- 811 unique internal targets and 11,257 fragment references checked.
- 397 published articles, including 135 news articles. No news article had complete structured place context under the audit's checks.
- All 397 articles had cover URLs. The audit flagged 46 incomplete photo-rights records and 28 groups of reused covers for review. These signals do not establish infringement.
- The deployed `/news-sitemap.xml` returned 404 and was absent from `robots.txt`. The feature branch includes the sitemap and its advertisement. Verify both after an authorized release.

## Verification

The first pass timed out during article inventory pagination. The audit now retries transient inventory failures up to twice and marks incomplete inventories as partial. The second pass reported `inventoryComplete: true` and `partial: false`; the separate HTML timeout still limits page coverage.

Use `OPENBLOG_AUDIT_ORIGIN=https://blog.naborajs.me` with `node scripts/audit-public-links.mjs` in a shell that supports that environment syntax. The audit makes read-only requests. Review the current output and retry transient failures before drawing conclusions.

## Follow-up

Review the photo-rights and geographic queues with an editor. Apply approved changes through the authorized workflow and verify public readback. Search rankings, AI citations and field performance need separate external measurements. No production data or services were changed during this audit.
