# Grep on Ubuntu editorial review

Article [Grep on Ubuntu 26.04](https://blog.naborajs.me/articles/grep-on-ubuntu-26-04-search-text-files-from-the-terminal-2da82f790f)

Review of the public article on 2026-12-16. These are proposed changes.
The published article has not been modified.

## Verify the test environment

The article describes the examples as tested on a particular Ubuntu host.
Request the original command transcript and version output. Until those are
available, remove the first-hand testing claim from the title, summary and
body and identify outputs as illustrative. The source links explain grep
behavior and do not establish that a particular host was used.

## Clarify literal searches

The basic search example is described as literal, although grep interprets
patterns as basic regular expressions by default. Use `grep -Fn 'ERROR' app.log`
for an explicitly fixed-string search. The [GNU grep manual](https://www.gnu.org/s/grep/manual/grep.pdf)
and [Linux grep manual page](https://man7.org/linux/man-pages/man1/grep.1.html)
document the distinction.

## Explain all exit statuses

Add the error case to the shell example. GNU grep normally returns 0 for a
selected line, 1 for no selected lines and 2 for an error. Quiet mode can
return 0 after a match even if an error occurred. Explain how this affects
`set -e` scripts, citing the exit-status section of the
[GNU manual](https://www.gnu.org/s/grep/manual/grep.pdf#page=15).

## Editorial handoff

Check the example output against a disposable directory, preserve the image
credit and source references, and review the rendered article after an
authorized update. Avoid describing unobserved output as measured.
