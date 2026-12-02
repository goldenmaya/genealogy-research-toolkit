---
name: yandex-archive
description: This skill should be used when the user asks to "download scans from Yandex Archive", "save a case from yandex.ru/archive", "download a scan from Yandex Search for archives", "get the full-resolution scan from the viewer", "record a direct link to a Yandex Archive scan", or mentions yandex.ru/archive catalog URLs, the viewer's 1:1 button, or fetching archival scans with a manifest and checksums. Covers a careful, rate-limited downloader that saves only what the site's own viewer loads, with hard stops on captcha, login and access limits.
version: 0.1.0
---

# Yandex Archive scan downloader

Yandex Archive (yandex.ru/archive, "Яндекс Поиск по архивам") hosts scans of archival cases. This skill downloads scans of a case you are entitled to view and records a direct link to each scan. The downloader drives a real, signed-in browser, saves only what the site's own viewer loads, and stops at the first sign of a block. The owner of the research stays in charge of every stop.

Scripts live in `scripts/` next to this file. Below they are called `<SCRIPTS>`; substitute the real absolute path before running a command (plugin install: `${CLAUDE_PLUGIN_ROOT}/skills/yandex-archive/scripts`; plain skill: `.claude/skills/yandex-archive/scripts` or `~/.claude/skills/yandex-archive/scripts`). Run them with `node` (version 22 or newer). Details: `scripts/README.md`.

Reading the downloaded scans with evidence-grade care is a separate step done with the sibling skill `handwritten-scan-reading`.

## URL forms

- Case: `https://yandex.ru/archive/catalog/<case-id>` (a UUID). An inventory opens the same way, with filters added.
- Scan: `https://yandex.ru/archive/catalog/<case-id>/<scan-number>`.
- Record a source with the scan URL without query or fragment, opened to check it. Links to search pages or the home page are not source links.
- The scan number is not the archival leaf number. The leaf is whatever the numbering on the image says; some cases have about two scans per leaf, or one per spread, and the first scans are often service pages.

## Modes

| Mode | Command flag | What is saved |
|---|---|---|
| preview (default) | none | the `type=preview` image the viewer loads when a scan opens, plus OCR (navigation only) |
| full | `--full` | the viewer's own full-size response: the tool presses the viewer's regular button labelled "Масштаб 100% (1:1)" and saves the bytes the viewer itself loaded |

A small preview is not enough for evidence-grade reading; use `--full` for that. Never call a preview an original in a source note: the manifest records `image.kind` (`preview` or `original`).

## Drivers

- `--via kimi` (default): the user's own main Chrome, where the Yandex sign-in already exists, through the Kimi WebBridge extension and its local daemon (`127.0.0.1:10086`). The tool opens its own tab and closes it at the end.
- `--via profile`: a separate Chrome profile controlled over the DevTools protocol (port `--port`, default 9333). The user signs in once in that window (`launch`); the tool never signs in for the user. The profile directory is `--profile-dir` or env `YANDEX_ARCHIVE_PROFILE_DIR`, with an OS-aware default; keep it private.

Only one browser agent at a time. Before starting a browser run, make sure nothing else is driving the same browser.

## Commands

```sh
S=<SCRIPTS>
OUT=<a directory outside git>; mkdir -p "$OUT"
node "$S/yadl.mjs" status
node "$S/yadl.mjs" download https://yandex.ru/archive/catalog/<case-id> -r 7     -o "$OUT" >> "$OUT/run.log" 2>&1   # one scan
node "$S/yadl.mjs" download https://yandex.ru/archive/catalog/<case-id> -r 95-97 -o "$OUT" >> "$OUT/run.log" 2>&1   # range, preview
node "$S/yadl.mjs" download https://yandex.ru/archive/catalog/<case-id> -r 95-97 -o "$OUT" --full >> "$OUT/run.log" 2>&1
node "$S/test.mjs"                                                                                               # offline tests
```

`-r` takes `7`, `95-97`, `95,97,100-101`; without it the scan number comes from a `.../<case-id>/<N>` URL. Other flags: `--no-ocr`, `--overwrite`, `--delay`, `--max`, `--timeout`, `--port`, `--profile-dir`. Exit codes: `0` success, `1` stop, `2` argument error.

## Pacing and hard rules

1. Strictly one scan at a time. At least 8 s between scans and at most 20 scans per run: pass `--delay 8 --max 20` (or stricter) on every run, preview included, even though the tool's preview defaults are looser (5 s, 50). The tool enforces 8 s and 20 only for `--full`. Pauses between separate runs are not enforced by the tool; keep them.
2. **Hard stop, no retries, on** HTTP 401/403/429, a captcha, a sign-in requirement or a redirect to the Yandex passport page, a message about restricted access, an unexpected redirect, or no image within the timeout. Stop, keep what was saved, and hand the exact site and the manual step to the owner. Never bypass a captcha, a login or an access limit; a captcha in one browser session does not mean a captcha in another, so do not switch sessions to get around it.
3. Never press the viewer's "eye" button ("mark as viewed"): it changes the account's state. The tool never presses it.
4. Never make your own requests to the image, image-grant or signed-URL endpoints, and never guess parameters. The tool only reads responses the viewer itself made, from Chrome's buffer.
5. Never write signature, expiry or token values into logs, manifests, notes or reports. The tool masks them; do not paste raw network requests anywhere.
6. Do not store cookies, credentials or session data, and do not commit the separate profile directory.
7. If a screenshot cannot be taken because the window is hidden or minimized, ask the user to bring the window to the front, retry once, then stop and record the exact case and scan.

## Output layout

```
<out>/images/<id8>-scan-0095.jpg          the image, byte for byte
<out>/ocr/<id8>-scan-0095.structuredMarkup.json   OCR markup (navigation only)
<out>/ocr/<id8>-scan-0095.ocr.txt         OCR lines (navigation only)
<out>/manifest.json                       per scan: direct URL, node_id, image.kind, pixel and byte size, sha256 of every file, masked viewer request, UTC time, driver
<out>/run.log                             stdout (final JSON) + stderr (progress, stop reason)
<out>/SHA256SUMS                          written by you after the download
```

Checksums, and recreate them after every further download into the same directory:

```sh
cd "$OUT" && find images ocr manifest.json -type f 2>/dev/null | sort | xargs shasum -a 256 > SHA256SUMS && shasum -a 256 -c SHA256SUMS
```

Yandex overlays a watermark on each delivered image, and its position can differ between deliveries. A sha256 therefore identifies one delivery, not the scan. To compare two deliveries of the same scan, compare size and the pixels outside the watermark.

## OCR is navigation only

Yandex OCR and `structuredMarkup` help to find a place in a case. They do not prove what a record says or that something is absent. Never give the `ocr/` folder, the OCR text or a manifest containing a page title to a reader of the scan: hand over only `images/` or crops cut from it. A negative OCR search is not a visual check of every page.

## Storage and sharing

- Store downloaded scans outside git, in a directory that is not a repository's working tree. The `.gitignore` of this toolkit ignores `scans/` and `yadl-out/` as common default names.
- Do not redistribute the scans, and do not upload them to external services unless the owner explicitly decides to and the site's terms allow it.
- In a source note record: the direct scan URL from the manifest, `image.kind`, pixel size, sha256, download date, and the location of `SHA256SUMS`.

## Common mistakes

- Treating a preview as the original, or a sha256 mismatch as corruption (the watermark differs per delivery).
- Running a long range back to back. Keep the pacing; split big jobs.
- Retrying after a 429 or a captcha. The only correct action is to stop and hand over.
- Passing OCR text to the reader and then calling the reading independent.
