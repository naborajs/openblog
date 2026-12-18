# Homepage performance check — 18 December 2026

One mobile Lighthouse 13.8.0 run per environment, using headless Brave on the same machine.

| Environment | Performance | Accessibility | Best practices | SEO | LCP | CLS | Transfer |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Public homepage | 68 | 100 | 100 | 100 | 3.28 s | 0.142 | 10,976 KiB |
| Local branch preview | 95 | 100 | 100 | 63 | 1.59 s | 0 | 2,250 KiB |

The public report identified original cover images as a major transfer cost and flagged layout shifts in the Explore content. The local preview used 124 public records and 119 covers, a loopback server and a non-indexable demo store. The demo indexing policy explains its SEO deduction. Network, data, cache and deployment differences limit direct comparison.

The branch now also gives content-addressed tunnel thumbnails a year-long immutable cache policy. Legacy thumbnail URLs retain a one-day cache policy. This change primarily benefits repeat visits and was made after the measurements above.

Repeat the public measurement after an authorized release. Multiple runs and field Web Vitals are needed to assess variability and real-user INP.
