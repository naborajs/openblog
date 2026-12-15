# Editorial corrections for review

These suggestions concern the public article versions inspected on 15 December
2026. Recheck the current text and sources before editing. An authorized editor
must approve and apply changes through the account workspace. No production
records were changed during this review.

## Haskell lazy evaluation

[Article](https://blog.naborajs.me/articles/haskell-lazy-evaluation-on-ubuntu-26-04-thunks-weak-head-normal-form-and-tested-ghci-9c0a0f0cbe)

The final source note cites `[6]`, but the source list contains five entries.
The note refers to the Haskell Wiki and the Haskell 2010 Report. Change that
citation to `[1][4]`, which already identify those works.

- [Haskell Wiki, lazy evaluation](https://wiki.haskell.org/Lazy_evaluation)
- [Haskell 2010 Report, strict evaluation](https://www.haskell.org/onlinereport/haskell2010/haskellch6.html)

The note also claims the examples were tested on the author’s host. The GHC
homepage does not establish that. Retain the claim only if the author can
provide the test output and environment details. Otherwise remove the claim
and the corresponding assertion of local testing from the title and body.

## Iran and Starlink reporting

[Article](https://blog.naborajs.me/articles/iran-says-seized-us-supplied-starlink-equipment-is-lawful-spoils-declines-to-confirm-b015417632)

The source list contains six entries, but two paragraphs cite `[7]` and
`[8]`. Keep the existing numbering and append these sources after checking
the current article version.

7. [The Washington Post, original report](https://www.washingtonpost.com/national-security/2026/11/28/iran-used-elon-musks-starlink-internet-satellite-system-attack-us/)
8. [CBS News, responses and uncertainty](https://www.cbsnews.com/news/iran-starlink-war-us-elon-musk-spacex-denies-trump-says-possible/)
9. [The Wall Street Journal, republished by To Vima](https://www.tovima.com/wsj/u-s-smuggled-thousands-of-starlink-terminals-into-iran-after-protest-crackdown)
10. [Anadolu, US response](https://www.aa.com.tr/en/americas/us-disputes-report-alleging-iranian-military-used-starlink-during-operations-against-american-forces/4142172)

Attribute the original allegation to the Post, the denial to SpaceX, and the
US response to the relevant officials, with `[7][8][10]` beside those claims.
Keep the allegation explicitly unconfirmed. Separate the February reporting
on the number of devices from the uncertainty about subsequent use. Attribute
that number to the Journal’s reporting with `[9]`; use `[6][8]` for the
spokesperson’s lack of confirmation. Remove any details that cannot be
supported by the cited sources.

After editing, check that every numbered reference resolves in the article
HTML and Markdown export. The operator API cannot change source lists, so the
second article requires the editor workspace.
