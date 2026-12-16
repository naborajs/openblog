# Archive source availability review

On 2026-12-16, the read-only checker traversed 20 pages of the public
OpenBlog article API, collecting 395 distinct slugs. The archive was live
during the scan, so pagination may have shifted. This is a point-in-time
availability check, not a verification of the claims in each article.

| Result | Observations |
| --- | ---: |
| Successful response | 871 |
| Redirect | 75 |
| Restricted response | 142 |
| Network error | 72 |
| HTTP error | 24 |
| Article without sources | 111 |

Source observations count each article's references, including repeated URLs.
The checker does not follow redirects. Access restrictions, timeouts and server
errors can reflect the checker or publisher environment. Retry them manually
before deciding a source is broken. The companion source-links review lists
candidate corrections for specific errors.

## Editorial follow-up

Prioritize the 111 articles without source records. Check the original text,
locate relevant primary sources, and review claims and dates before proposing
any update. Where evidence is unavailable, flag the article for an editor.
Verify each proposed replacement against the specific claim. No production
article or database was changed by this audit.

The resumable page reports were kept in the local temporary directory
`openblog-source-pages-20261216`. Re-run the documented checker for current
results before applying a correction.
