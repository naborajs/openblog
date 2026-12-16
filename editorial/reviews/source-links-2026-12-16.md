# Source link corrections

The first 20 articles were checked on 2026-12-16. The resumable report is
stored locally in the temporary directory under openblog-source-pages-20261216.
It recorded two HTTP errors, four network errors, two redirects and nine
restricted responses. Restricted and network responses need another check.

## Fail2ban

The linked GitHub path returned 404. Replace it with the upstream
[jail configuration](https://github.com/fail2ban/fail2ban/blob/master/config/jail.conf).
Review the article's claimed test results separately.

## Tar

The linked Open Group tar path returned 404. For GNU tar examples, cite the
[GNU tar manual](https://www.gnu.org/software/tar/manual/tar.pdf) or the
[Linux tar manual page](https://www.man7.org/linux/man-pages/man1/tar.1.html).
Check the examples against the stated GNU tar version before publication.

## Redis

The second page contained a 404 for the former Redis security documentation
path. Replace it with the official [Redis security overview](https://redis.io/docs/latest/management/security/).
Check the article's commands against the installed Redis version separately.

## Kyiv car bombing report

The Kyiv Post URL returned HTTP 400 to the automated checker. This may be
request filtering. Verify manually before removing the citation. The
[Associated Press report](https://apnews.com/article/78b77d819e3b19773f01337bd4335d73)
provides an independent account of the incident. Check attribution and timing
against the article before adding it as a supporting source.

## Additional sources on page four

- The xargs manual URL returned 404. Use the [GNU xargs manual page](https://man7.org/linux/man-pages/man1/xargs.1.html) for GNU options.
- The sysstat `doc/sar.8` URL returned 404. The upstream [sar manual source](https://github.com/sysstat/sysstat/blob/master/man/sar.in) documents the command. Match options to the article's version.
- The Haskell guide directory returned 404 to the checker. The [GHC 9.10.3 guide index](https://downloads.haskell.org/ghc/9.10.3/docs/users_guide/index.html) is available in the source review.
- The Jiji report returned 404 and its domain restricts automated access. Review manually; do not substitute an unrelated report.

## Page five news sources

- The Middle East Eye live-blog link returned 404. The [Saudi Press Agency report](https://spa.gov.sa/en/N2746805) describes a December 9 coalition statement about two cruise missiles. Match the date and distinguish the claim from independent confirmation.
- The RFI link returned 404. The [Gambia Participates observer statement](https://www.gambiaparticipates.org/media/publications/GP_2026_Presidential_Election-_Preliminary_Statement_CTRZT8j.pdf) provides election results. Review the article's wording and source attribution before replacing the link.

## Pages six and seven

- Kyiv Post returned HTTP 400 for the Kyiv and Kaniv report. The [Kyiv Independent report](https://kyivindependent.com/ballistic-missiles-slam-kyiv-after-air-raid-alarms-sound/) covers Kyiv and mentions Kaniv. Check the different casualty totals and their time windows.
- Kompas returned HTTP 500 for the Papua report. Retry the original source. The [CNA report](https://www.channelnewsasia.com/asia/indonesia-papua-deadly-riot-decades-conflict-territorial-dispute-6667956) covers the unrest and displacement figures.

## Page eight technical sources

- The UFW link returned 404. Use the [Ubuntu UFW manual](https://manpages.ubuntu.com/manpages/noble/man8/ufw.8.html) or [Ubuntu firewall guide](https://ubuntu.com/server/docs/how-to/security/firewalls/), checking version-specific examples.
- The crates.io link returned 404 to the checker. The [upstream ripgrep repository](https://github.com/BurntSushi/ripgrep) documents installation and usage. The registry link may be subject to request filtering.

## Page nine systemd source

The freedesktop wiki link returned 404. The upstream
[systemd service unit manual](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html)
documents service configuration. Use the installed version's manual when checking options.

## Pages ten through twelve

- GHC and ripgrep links repeat the earlier documentation issues. Use the [GHC guide index](https://downloads.haskell.org/ghc/9.10.3/docs/users_guide/index.html) and [ripgrep repository](https://github.com/BurntSushi/ripgrep).
- The DWP Guardian URL returned 404. The [DWP notice](https://www.gov.uk/government/news/temporary-disruption-to-some-dwp-online-services) records the disruption and subsequent updates. Preserve the original reporting date.
- The shortened Euronews link returned 404. The [Euronews video page](https://www.euronews.com/video/2026/11/29/albania-clashes-erupt-for-second-day-as-protesters-demand-pms-resignation) covers the Tirana protests.
- The Australian weather warning URL returned 404. Warnings change over time. Locate an archived bulletin for the specific date before correcting the citation.
- The logrotate changelog moved to [ChangeLog.md](https://github.com/logrotate/logrotate/blob/main/ChangeLog.md).
- The Uganda institute URL returned 404. Its [trial announcement](https://uvri.go.ug/news/africas-first-moderna-mrna-phase-1-bundibugyo-ebolavirus-vaccine-trial-launched/) has a different slug.
- The IRNA link returned 404. The [Dawn report](https://www.dawn.com/news/2048532) attributes the December 2 claim to Iranian state media. Check the article's date and attribution.

## Page thirteen ABC report

The ABC News URL returned 404. The [canonical ABC News article](https://abcnews.com/International/wireStory/zelenskyy-warns-imminent-major-russian-attack-ukraines-power-138468250)
uses the same story ID without the extra path segment. Check the article's
November 26 reporting date when updating the citation.

These are proposed editorial changes. Published articles remain unchanged.
