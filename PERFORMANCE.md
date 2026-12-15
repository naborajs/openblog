# OpenBlog performance baseline

Measured 2026-12-15 with Lighthouse 13.8.0, Chromium, default mobile simulation.
These are lab measurements from one machine. Live results reflect the current public
deployment. Local results use the demo store and the feature branch.

## Public site

| Page | Performance | Accessibility | Best practices | SEO | LCP | CLS | Transfer |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Home | 48 | 100 | 100 | 100 | 7.95 s | 0 | 11.35 MB |
| News | 79 | 92 | 100 | 100 | 5.78 s | 0 | 4.08 MB |

The live run found large original JPEGs in cards and the lead image. The feature branch
serves responsive WebP variants for content-addressed covers, including the orbit and
video posters. The News feed landmark also fixes the reported ARIA issue. These changes
have not been deployed. Public measurements must be repeated after an authorized release.

## Local feature branch

| Page | Performance | Accessibility | Best practices | SEO | LCP | CLS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Home, run 1 | 99 | 100 | 100 | 69 | 1.65 s | 0 |
| Home, run 2 | 99 | 100 | 100 | 69 | 1.71 s | 0 |
| Home, run 3 | 95 | 100 | 100 | 69 | 1.79 s | 0 |
| News | 100 | 100 | 100 | 69 | 1.73 s | 0 |
| Blogs | 100 | 100 | 100 | 69 | 1.64 s | 0 |

The demo store intentionally emits noindex and disallows crawling, causing the local
SEO deduction. Its content and network differ from production. The local News and Blogs
transfers were approximately 186 KB and 172 KB in the final runs. Lab tests cannot
establish real-user INP or search ranking. Use field data where available.

## Repeat

Run Lighthouse against a local preview or the public URL, then evaluate the report.

```powershell
New-Item -ItemType Directory -Force work | Out-Null
npx --yes lighthouse@13.8.0 https://blog.naborajs.me/ --output=json --output-path=work/home-lh.json --only-categories=performance,accessibility,best-practices,seo
node scripts/check-lighthouse.mjs work/home-lh.json
```

Create the ignored `work/` directory first. Lighthouse requires a local Chrome installation.
Repeat each page several times and retain the range. The checker evaluates the engineering
targets for scores, LCP and CLS; measure INP from field data separately.

## Warm image variants

The app generates responsive variants on demand. Before an authorized release,
the runtime user can warm the same cache in bounded batches to reduce cold
conversion latency. Run the inventory first from the app directory.

```sh
node scripts/warm-cover-variants.mjs --media-dir /home/ubuntu/apps/openblog/public/media --limit 25
node scripts/warm-cover-variants.mjs --media-dir /home/ubuntu/apps/openblog/public/media --limit 25 --execute
```

The first command only inventories files. The second writes derived WebP files
to the runtime's temporary cache, processing one conversion at a time. Use the
reported `nextAfter` as `--after FILENAME` for the next batch. Retry any
reported failures before advancing. Run as the same user and with the same
temporary directory as the service. Cache files can be regenerated after a
reboot. Check available disk space before warming the full archive.
