# Reviewing news source dates

Save a public news article API response as JSON and run
`npm run audit:news-dates -- --input ARTICLE.json`. The command reads the
article's sources sequentially and reports explicit publication dates from
HTML metadata and Article JSON-LD. It makes no changes to OpenBlog.

An older-source or later-source result calls for an editor to check whether
the source supports the event and timeframe claimed. A background source can
legitimately be old. An unknown result means supported metadata was absent.
Ambiguous metadata, unavailable pages, redirects and blocked URLs require
manual review. Verify the event date and individual claims against the source
text as well. A matching publication date alone cannot establish accuracy.

The checker accepts HTTPS public destinations, pins validated DNS addresses,
does not follow redirects, and bounds response size and time. It omits URL
queries from its output. Use the existing source-link audit for link status
and record corrections through the normal editorial approval process.
