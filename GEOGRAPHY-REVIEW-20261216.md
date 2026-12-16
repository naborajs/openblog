# Geographic context review

This is an editorial review of three public news records inspected on 16 December
2026. No production records were changed. Recheck each article and its sources
before applying a correction. The map should identify a relevant place, and
label the point accurately when the event happened near that place.

## Khasab, Oman

Article slug

`uae-flagged-dhow-msv-emirates-5-attacked-off-khasab-oman-two-indian-crew-members-miss-e08eb97552`

[Akashvani](https://newsonair.gov.in/two-indian-crew-members-missing-three-injured-after-vessel-attack-near-oman/)
reports the incident near Khasab and treatment of injured crew in the city.
[GeoNames](https://www.geonames.org/287614/khasab.html) identifies Khasab in
Musandam Governorate, Oman, at 26.17993, 56.24774. These are city coordinates.
They do not establish the vessel's position or the attack location.

Proposed location entry for editorial review

```json
{
  "name": "Khasab",
  "region": "Musandam Governorate",
  "country": "Oman",
  "context": "Reports place the incident near Khasab, where injured crew were treated. The marker identifies the city; the vessel's exact position remains unconfirmed.",
  "latitude": 26.17993,
  "longitude": 56.24774,
  "source_url": "https://newsonair.gov.in/two-indian-crew-members-missing-three-injured-after-vessel-attack-near-oman/",
  "verified": true
}
```

The source URL appears in the current article's source list. Record the GeoNames
coordinate reference in the editorial source list if the editor approves it.
Use the authorized editorial workflow and verify the public map and place
filter after any approved update.

## Woolworths cyber incident

The [company update](https://www.woolworthsgroup.com.au/au/en/our-newsroom/media-releases/latest-news/2026/woolworths-group-cyber-incident-update.html)
describes impacts across Australia and New Zealand. The
[ASX update](https://announcements.asx.com.au/asxpdf/20261214/pdf/077t1md67r9rgq.pdf)
names particularly challenged Australian regions. Review the article's scope
and add only locations supported by the article's source list. A single city
marker would misrepresent the breadth of the disruption.

## Nvidia shipments

The report concerns shipments to China. A photograph of the company's
California headquarters does not establish that the shipment suspension
occurred there. Review the underlying reporting before adding a location.
Leave the location empty when a meaningful geographic point cannot be
supported.

## Preparing an editorial patch

Save the public article detail JSON and an array of researched location records
as separate private JSON files. Run
`node scripts/prepare-story-place.mjs article.json locations.json` to validate
the records against the article's existing sources and preserve its existing
locations. The command prints a proposed patch and makes no network writes.
It rejects duplicate, incomplete or unsupported records. The `verified` flag
records the editor's decision and does not establish factual accuracy by itself.

For the authorized Hermes update workflow, provide the resulting `locations`
along with the required `geography_review` metadata described in README.md.
Review the source and coordinate evidence first, use the submission helper's
dry run, and verify the public article and place filter after any approved
update. The Khasab proposal above passed the local payload validation against
the live article's source list. No production update was made.

## Finding candidates from source evidence

Download `cities15000.zip` from the [GeoNames export](https://download.geonames.org/export/dump/)
and extract `cities15000.txt` outside the repository. GeoNames data is provided
under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); retain the
attribution and coordinate reference when using its data. This dataset omits
many smaller places and does not establish where an event occurred.

Save the public article detail as `article.json`. Supply `evidence.json` as an
array of objects containing `url` and `text`, using excerpts from the actual
sources listed on that article. Keep these files private and respect source
licensing. The helper reads supplied text and makes no network requests.

```sh
node scripts/suggest-story-places.mjs --article article.json --evidence evidence.json --gazetteer /path/to/cities15000.txt
```

The output lists matching names, coordinates, source excerpts and GeoNames links.
It flags multiple candidates and caps displayed candidates at ten. A name match
can refer to a person, organization or unrelated place. Review the actual source
and article scope, confirm the appropriate geographic feature, and write an
accurate context statement before setting `verified: true`. Do not treat the
suggestions as publication-ready. Use the patch preparation step above only
after editorial verification.

The helper was also exercised against the official `cities15000` export and
the live Khasab article above, using a short paraphrase of the cited Akashvani
report. It returned Khasab, Oman (26.17993, 56.24774), GeoNames ID 287614.
The result identifies the city, not the vessel's position. No article was updated.
