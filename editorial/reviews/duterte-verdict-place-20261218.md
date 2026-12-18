# Duterte verdict — geographic review

Article: `philippine-senate-convicts-vice-president-sara-duterte-removes-her-from-office-and-ba-40f64fc078`

The [Philippine News Agency report](https://www.pna.gov.ph/article/senate-court-convicts-vp-sara-bars-her-from-public-office)
uses a Manila dateline. The [ABS-CBN verdict report](https://www.abs-cbn.com/news/nation/2026/12/17/with-sara-duterte-trial-done-senate-dissolves-impeachment-court-1933)
also uses a Manila dateline. For the event venue, [Philstar's report](https://www.philstar.com/headlines/2026/12/17/2577479/sara-duterte-convicted-removed-office-historic-impeachment-vote)
identifies the Senate in Pasay, Metro Manila in its photo captions. [GeoNames](https://www.geonames.org/1694611/pasay.html)
lists Pasay at 14.53748, 121.00144.

Hold the location update until an authorized editor confirms the venue report
and adds its URL to the article sources. A dateline alone does not establish
the venue. The city reference point is not the precise Senate building.
No production article was changed.

Suggested location after adding the venue source

```json
{
  "name": "Pasay",
  "region": "National Capital Region",
  "country": "Philippines",
  "context": "The Senate impeachment court held the verdict proceedings at the Senate in Pasay, Metro Manila.",
  "latitude": 14.53748,
  "longitude": 121.00144,
  "source_url": "https://www.philstar.com/headlines/2026/12/17/2577479/sara-duterte-convicted-barred-office-historic-impeachment-vote",
  "verified": true
}
```

Validate the proposed patch against the updated article and retain any existing
verified locations. The agent API requires the source URL to match exactly.
