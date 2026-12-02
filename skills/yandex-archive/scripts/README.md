# yadl: Yandex Archive scan downloader

Downloads scans from Yandex Archive (`https://yandex.ru/archive`) for personal genealogical research. Requires Node 22 or newer (uses the built-in `fetch`, `WebSocket` and `node:test`); no packages to install. Files: `yadl.mjs` (commands), `drivers.mjs` (browser modes), `cdp.mjs` (Chrome DevTools Protocol client), `lib.mjs` (parsing, manifest, checks), `test.mjs` (offline tests).

```sh
S=/path/to/skills/yandex-archive/scripts       # see the README of the repository, "Finding the scripts directory"
node "$S/yadl.mjs" --help
node "$S/test.mjs"                              # offline tests, synthetic ids only; all must pass
```

## Principle

- **The tool makes no requests of its own to images, APIs, image grants or signed URLs, and never guesses parameters.** It opens the scan page in a browser and saves exactly the bytes the site's own viewer loaded (Chrome's buffer, CDP `Network.getResponseBody`).
- By default it saves the `type=preview` image (which the viewer loads when a scan opens) into `images/`, and the OCR markup `structuredMarkup` (also loaded by the viewer) and the OCR text lines of the page separately into `ocr/`.
- `--full`: the tool waits until the viewer has finished its own image grant, presses the viewer's regular button labelled "Масштаб 100% (1:1)" like a person would, and saves the bytes of the viewer's own `type=original` response; then it presses "Показать целиком" (fit to window). The signed address is never repeated or saved: the manifest keeps only `id` and `type`, every other parameter is masked or dropped. If the response did not arrive in full or is not 200, the scan is skipped (`full_failed`), with no retry.
- It never sees or stores logins, passwords, cookies or tokens.

## Mode 1 (default): your main Chrome through Kimi WebBridge, `--via kimi`

Uses the Yandex sign-in already present in your main Chrome. Needs the Kimi WebBridge extension in Chrome and its daemon on `127.0.0.1:10086`. If the daemon is not running, the tool starts it the standard way (`kimi-webbridge start`) and waits up to 60 s for the extension to connect; it never stops or restarts the daemon. The binary is looked up at `~/.kimi-webbridge/bin/kimi-webbridge`; set `KIMI_WEBBRIDGE_BIN` if yours is elsewhere. The tool opens its **own** tab in its own tab group ("Archive scan download") and closes it at the end, also on error; it does not touch other tabs.

If `status` shows `extension_connected: false`, open Chrome and enable the extension. If you are not signed in to Yandex, the run stops with reason `login`; you sign in yourself.

Note: the bridge daemon is a third-party tool; check its own documentation for what it reports to its developer.

## Mode 2 (fallback): a separate Chrome profile, `--via profile`

A separate Chrome instance with its own profile and CDP port 9333 (`--port`). Your main profile is untouched. You must sign in to Yandex yourself once in that window: `node "$S/yadl.mjs" launch`, then press the site's sign-in button. Without a sign-in, scan pages redirect to the Yandex passport page and the tool stops.

- Profile directory: `--profile-dir <dir>`, or env `YANDEX_ARCHIVE_PROFILE_DIR`. Default by OS: macOS the `Application Support` folder of your `~/Library`, subfolder `yandex-archive-profile`; Windows `%LOCALAPPDATA%\yandex-archive-profile`; otherwise `${XDG_DATA_HOME:-~/.local/share}/yandex-archive-profile`. The profile holds your sign-in session: keep it private, never commit or share it.
- Chrome binary: env `CHROME_BIN`; default by OS: the standard macOS app path, the standard Windows `Program Files` path, or `google-chrome` on PATH.

## Commands

```sh
node "$S/yadl.mjs" status                                                                   # Kimi bridge and the separate profile
node "$S/yadl.mjs" download https://yandex.ru/archive/catalog/<case-id> -r 95-97 -o <dir>          # preview
node "$S/yadl.mjs" download https://yandex.ru/archive/catalog/<case-id> -r 95-97 -o <dir> --full   # 1:1
node "$S/yadl.mjs" download https://yandex.ru/archive/catalog/<case-id>/95 -o <dir>                # one scan from the URL
node "$S/yadl.mjs" download https://yandex.ru/archive/catalog/<case-id> -r 7 -o <dir>              # one scan through -r
node "$S/yadl.mjs" launch                                                                   # --via profile only
```

`download` options: `-r` (`7`, `95-97`, `95,97,100-101`; without it, the number from the URL), `-o` (directory, created), `--delay` (default 5 s, at least 3; with `--full` 8, at least 8), `--max` (default 50; with `--full` 20), `--overwrite`, `--full`, `--no-ocr`, `--timeout` (60 s), `--via kimi|profile`, `--port`, `--profile-dir`.

## Output (the `-o` directory)

Images and OCR go into **different subfolders** so a reader can be given the images only:

- `images/<first 8 chars of case id>-scan-0095.jpg`: the image, byte for byte;
- `ocr/...-scan-0095.structuredMarkup.json`: OCR markup as the viewer loaded it;
- `ocr/...-scan-0095.ocr.txt`: OCR lines from the page, not normalized (navigation only);
- `manifest.json`: per scan the direct link `https://yandex.ru/archive/catalog/<case-id>/<scan>`, `node_id`, page title, UTC time, mode (`via`), file paths relative to `-o` (`files.image`, `files.markup_json`, `files.ocr_txt`), `image.kind` (`preview` or `original`; with `--full`, `image.preview` holds the size and sha256 of the preview), pixel and byte sizes, sha256 of all files, and the masked viewer request label;
- `run.log`: written by you with a shell redirect (see below).

`--no-ocr` saves no OCR or markup (`null` in the manifest). Scans already downloaded are skipped; `--overwrite` replaces them. Writes are atomic (temp file, fsync, link/rename).

The tool does not write `SHA256SUMS`; create it after the download:

```sh
cd <dir> && find images ocr manifest.json -type f 2>/dev/null | sort | xargs shasum -a 256 > SHA256SUMS && shasum -a 256 -c SHA256SUMS
```

(`shasum` is macOS/Linux; on Linux `sha256sum` works the same way.) Regenerate `SHA256SUMS` after any further download into the same directory, because the manifest changes. `<dir>/run.log` lives in the root, outside `images/` and `ocr/`.

## Hard limits

- Strictly sequential, one scan at a time, numbers ascending. There is no pause before the first scan of a run; `--delay` is observed before each following scan that is actually opened (skipped, already downloaded scans cause no pause). Pauses between separate runs are not enforced; keep them yourself.
- Log: stdout is the final JSON (`ok`, `stopped`, `downloaded`, `skipped`, `full_failed`), stderr is the progress and the stop reason. Append both to a log: `... -o "$OUT" >> "$OUT/run.log" 2>&1` (create `$OUT` first).
- Immediate stop **with no retry**: HTTP 401/403/429, captcha, a sign-in button or redirect to the passport page, a message about restricted access, an unexpected redirect, no image within `--timeout`. What was already saved stays.
- The tool never presses the viewer's "mark as viewed" (eye) button or any element that changes account state.
- Exit codes: `0` success; `1` stop (reason in stderr and in the JSON `stopped`); `2` argument error.
- The bridge command `navigate` to `about:blank` with a new tab hangs and leaves an orphan tab, so the tool opens `https://yandex.ru/archive/` first. If an empty `about:blank` tab is left over, close it manually.

## Watermark and sha256

Yandex overlays a semi-transparent watermark on the image it delivers. In a check of one scan fetched twice, size, JPEG structure and quantization tables were identical and the pixels outside the watermark matched exactly; only pixels in the watermark area differed (the text sat in a different place). So sha256 identifies **one delivery**, and a byte-for-byte match with an earlier download is not expected. To compare two deliveries, compare size and pixels outside the watermark, not sha256.

## Typical quality

| Mode | What is saved | Typical size |
|---|---|---|
| default | `type=preview` | around 800 px wide, a few hundred KB at most (varies between deliveries) |
| `--full` | `type=original` after "1:1" | the full-resolution scan, several thousand px per side, about 2 MB |

Preview size is not constant. A small preview is not enough for evidence-grade reading; use `--full` for that.
