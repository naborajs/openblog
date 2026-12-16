# Homepage performance measurement, 16 December 2026

One mobile Lighthouse run against the public homepage using headless Brave
measured performance 59, accessibility 100, best practices 100 and SEO 100.
LCP was 4,112 ms, CLS 0, and total blocking time 700 ms. The page transferred
about 8,716 KiB. The largest individual image responses were approximately
863, 734, 727 and 726 KiB. The report identified the lead cover as the LCP
element. Results vary with network, cache and server load.

The feature branch serves responsive WebP cover variants and tunnel thumbnails.
The tunnel now limits concurrent image decoding to eight and releases its
images on close. Browser checks exercise the concurrency limit with delayed
image responses. These changes remain on the feature branch.

A separate local demo run measured performance 99, accessibility 100, best
practices 100, LCP 1,658 ms and CLS 0. Its SEO score was 69 because demo pages
intentionally disallow indexing. The demo uses a small fixture archive and
cannot establish production performance or the feature branch's improvement
on the full live dataset. Re-run against an authorized production-like preview
with representative media, then against the live site after an approved release.

Lighthouse does not establish field INP or 60 FPS on all devices. Use the
opt-in Web Vitals measurements and representative device traces for those
targets. The raw reports were kept outside the repository in the local
temporary directory.
