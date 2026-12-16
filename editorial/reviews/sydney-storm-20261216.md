# Sydney storm report — editorial review

Article: `severe-thunderstorm-brings-flash-flooding-and-power-outages-across-sydney-8331717c71`

Reviewed the public article on 16 December 2026. The report contains detailed
incident, rescue and outage figures without inline citations. The
[NSW SES release](https://www.ses.nsw.gov.au/news/nsw-ses-responds-flash-flooding-across-sydney)
containing the 560 incidents, 40 rescues and named suburbs appears in the
[agency's archive](https://www.ses.nsw.gov.au/news?page=8) under 27 February
2026. A [dated republication](https://www.miragenews.com/nsw-ses-responds-to-flash-flooding-across-sydney-1627935/)
also identifies February. These figures cannot establish the December impact.
The Weatherzone URL also needs checking against the warning described.

A [proposed correction](../proposals/sydney-storm-corrected.md) uses dated
December utility updates and a contemporaneous NSW warning. It needs an
editor to add the sources and approve the revision. No live article was changed.

The read-only news-date checker was run on the live article. It found a
15 December publication date on the Nine page and no supported publication
metadata on the SES or Weatherzone pages. The February date above was verified
manually. Missing metadata is not evidence of a current source.

## Evidence to use in a correction

- [Endeavour Energy's dated incident updates](https://www.endeavourenergy.com.au/Live-Incident-December-2026)
  report about 25,000 customers impacted on 15 December. The 16 December
  4:30 pm update reports approximately 1,400 still without power. These are
  different measures and times. Do not describe the peak figure as the
  number still without power.
- [NSW HazardWatch](https://www.hazardwatch.gov.au/alert/e8ac7be4-b480-4337-b235-a6d0eca04263)
  records a 15 December severe-thunderstorm warning near Badgerys Creek and
  Leppington, including possible flash flooding. A warning alone does not
  establish observed flooding at every location.
- The [Nine report](https://www.nine.com.au/australia-news/nsw/severe-thunderstorms-close-roads-knock-out-power-for-thousands-20261215-p61mpo.html)
  describes road closures and storm damage. Its full text was not accessible
  in this review, so recheck individual claims before retaining them.

## Suggested edit

Lead with the dated utility estimate and attribute it to Endeavour Energy.
Separate the warning from observed damage. Remove or independently verify the
560 incidents, 40 rescues, Ausgrid count and precise road closures. Check the
original NSW SES report for its date and geographic scope before using totals.
Use the dated restoration update with its timestamp, and add inline citations
next to each supported claim. Preserve the original publication date.

The proposed [Sydney location record](../proposals/sydney-storm-locations.json)
uses the article's existing Nine source. Its search excerpt describes flooding
in Sydney's west and outages across the region. [GeoNames](https://www.geonames.org/2147714/sydney.html)
lists the Sydney reference coordinates and administrative hierarchy. The point
does not identify the storm's precise position. The proposal passed the local
payload validator against the public article on 16 December. Full access to the
Nine report was unavailable, so recheck the report before approving the record.
Add any new evidence sources through the authorized editor workflow first.
The agent PATCH route cannot change the source list.

No production article was changed. This review is a proposed correction and
requires editorial verification before publication.
