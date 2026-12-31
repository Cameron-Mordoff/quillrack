# 0014: Languages

Date: 2026-12-30
Status: accepted

## Decision

Quillrack finds out what language a text is in, and shows it in the status bar. A click there, or Format > Language, changes it for the tab. That choice lasts until the tab is closed, also over a restart.

The first clear answer counts:

1. What the user picked for this tab
2. The name of the file, and then its extension. What copies have added to their name does not matter, such as `site.yml.bak` or `nginx.conf.example`
3. The first line, or a line for Vim or Emacs
4. The text itself, if the name says nothing

If nothing is clear, the text stays plain. A wrong guess is worse than none.

143 languages have colors. They come from `@codemirror/language-data` (MIT), which loads each one when it is first needed.

## When it looks at the text

- **When a file is opened, reloaded or saved under a new name.** A guess stays until something else is clear, so a file does not lose its colors because it is half empty for a moment.
- **When something is pasted into an empty tab.** After that, the language does not change while someone works on the text, until it is saved.
- **Only the first 64 KB**, and of those at most 400 lines. This took 12 ms at most in every file we tried.

Names that programs use for different things say nothing, such as `.conf`, `.cfg`, `.config` and `.in`. `.txt`, `.log` and `.csv` are always plain, whatever is in them. So are files in languages without colors so far: Batch, Terraform, Bicep and KQL (Phase 3).

## How sure it is

JSON, XML, HTML, YAML, INI, TOML, Dockerfiles, Nginx and diffs have a form that can be checked. PowerShell, shell, Python and SQL have typical lines, which give points. One of them needs 4 points and half as many again as the next one. Texts that look like sentences, or like one of the languages without colors, never count.

We tried it on 5,552 files from this PC, without telling it their names. 929 were right, and most others stayed plain, which includes all 250 text files and every language that it does not try to recognize. 15 were wrong, such as a README that starts with an HTML tag. All 15 have a name that decides first.

## Long texts

Colors are the slow part of a long text. Above 2 million characters they are off, and the status bar says so. Picking the language turns them on, up to 20 million.

Measured on the Windows PC (i7-12700K), release build, one run, typing at the end of a 2 MB file. The first column is right after opening the file, before the parser has read all of it. All times are p95 per key.

| | At once | After a pause |
|---|---|---|
| PowerShell, shell, INI, TOML, Dockerfile, Nginx, C#, diff | 2 to 4 ms | 1 to 4 ms |
| JSON, XML, YAML, SQL, CSS, JavaScript, TypeScript, Python | 22 to 23 ms | 2 to 3 ms |
| HTML | 27 ms | 3 ms |
| Markdown | 30 to 35 ms | 23 to 28 ms |
| YAML with a comment before every item | 24 ms | 24 ms |

The goal is 16 ms. No language has a lower limit, because it would not help: CodeMirror stops after 20 ms per key and goes on when the user pauses. Only the last two rows stay slow. (On December 30 we measured Markdown again, also in the version from before, and corrected its row. The first run said 25 and 14 ms.) The YAML parser cannot use its earlier work if a comment comes before every item. That costs as much at 150 KB as at 2 MB, and taking the colors away from such small files would be worse.

## Scrolling

CodeMirror colors the first 3,000 characters, and what comes into view later only after a pause: 0.1 seconds in Chromium, and 0.5 seconds or more in Safari. On the Mac, every new page was plain for about a second. So Quillrack does it before the page is drawn, with up to 10 ms of work per frame. A test scrolls through long files and fails if one page is drawn without its colors.

## What it costs

- **Start:** 0.41 s instead of 0.38 s (median of 10), because the menu has every language.
- **Installer:** 2.85 MB instead of 2.52 MB. Each language is a small file in it.

## Not chosen

- **Everything else that CodeMirror's languages bring**, such as closing tags in HTML and going on with a list in Markdown. They would change what typing does, depending on a guess. Closing brackets do not appear by themselves either: see `0015-editing.md`.
- **Guessing while someone types.** The colors would jump, and handoff section 6 says no.

## Not covered

- **Your own rules**, such as `*.conf` is always Nginx. The handoff has them as the second answer. They fit into the settings later.
- **A closed tab forgets its choice.** Reopening it finds out the language again.
- **PowerShell** has an old and simple grammar. It knows only common cmdlets, and variables have no color of their own. Phase 3 has custom grammars.
