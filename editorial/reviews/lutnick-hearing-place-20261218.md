# Lutnick hearing — geographic review

Article: `lutnick-defends-nvidia-s-china-chip-licenses-at-senate-export-control-hearing-05bfa0e12b`

The public article describes a Senate Banking Committee hearing on 17 December.
The [committee hearing page](https://www.banking.senate.gov/hearings/oversight-of-u-s-export-controls/)
lists the Hart Senate Office Building, room 216. [Senator Banks's release](https://www.banks.senate.gov/news/press-releases/this-morning-sen-banks-to-question-secretary-lutnick-at-senate-banking-hearing/)
places the event in Washington, D.C. [GeoNames](https://www.geonames.org/4140963/washington.html)
provides the city reference point 38.89511, -77.03637.

The article currently lists a different hearing URL. Have an authorized editor
verify and add the working committee URL to the article's sources first. The
agent PATCH endpoint requires an exact existing source URL. The city point
represents Washington, not the hearing room. No production data was changed.

Suggested location after the source is added

```json
{
  "name": "Washington",
  "region": "District of Columbia",
  "country": "United States",
  "context": "The Senate Banking Committee scheduled the export-controls hearing in the Hart Senate Office Building in Washington, D.C.",
  "latitude": 38.89511,
  "longitude": -77.03637,
  "source_url": "https://www.banking.senate.gov/hearings/oversight-of-u-s-export-controls/",
  "verified": true
}
```

Validate the record against the current article using
`scripts/prepare-story-place.mjs` after the source update. Preserve other
verified locations and review the proposed patch before authorizing publication.
