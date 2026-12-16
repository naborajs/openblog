# Story place review — 16 December 2026

These are editorial proposals. No live articles were changed. Recheck the
article and source before applying a patch through the authorized workflow.

## Sydney storm

Article: `severe-thunderstorm-brings-flash-flooding-and-power-outages-across-sydney-8331717c71`

The [NSW SES report](https://www.ses.nsw.gov.au/news/nsw-ses-responds-flash-flooding-across-sydney)
describes flooding across Sydney and identifies several affected suburbs.
[GeoNames](https://www.geonames.org/2147714) identifies Sydney, New South Wales,
Australia, at -33.86785, 151.20732. This is a city reference point, not the extent
of the flooding. A different Sydney exists in Canada.

Proposed location record

```json
{
  "name": "Sydney",
  "region": "New South Wales",
  "country": "Australia",
  "context": "NSW SES reports flash flooding across parts of Sydney, including several southwestern suburbs. The marker identifies the city, not the full affected area.",
  "latitude": -33.86785,
  "longitude": 151.20732,
  "source_url": "https://www.ses.nsw.gov.au/news/nsw-ses-responds-flash-flooding-across-sydney",
  "verified": true
}
```

## Kyiv reporting

Article: `russian-missile-strike-kills-seven-in-kyiv-amid-record-prisoner-of-war-swap-69cadecd6a`

The article lists Ukrinform and Kyiv Post reports. Their pages could not be
opened directly during this review. Search results and [The Kyiv Independent](https://kyivindependent.com/russian-ballistic-missiles-slam-kyiv-in-massive-attack-as-prisoner-exchange-underway/)
identify Kyiv as a location, and [GeoNames](https://www.geonames.org/703448)
lists the city at 50.45466, 30.5238. Hold the patch until a listed source can
be inspected directly. The city coordinate does not identify the impact site.
