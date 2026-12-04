# genealogy-research-toolkit

A Claude Code plugin with tools and methods for genealogical research, built around one rule: Claude does the legwork, the human owner decides every uncertain fact.

## Skills

| Skill | Status | What it does |
|---|---|---|
| `yandex-archive` | available | Careful downloader for scans on Yandex Archive: saves only what the site's own viewer loads (preview, or full size through the viewer's 1:1 button), with a manifest, checksums and hard stops. See "Yandex Archive downloader" below. |
| `elar-archive` | available | Downloader for case scans on regional archive portals built on the ELAR system (Deep Zoom file viewer): runs inside your own signed-in Chrome tab, saves each file at its native zoom level, then packs the files into a case folder with a manifest and SHA-256. See "ELAR archive downloader" below. |
| `handwritten-scan-reading` | available | Evidence-grade reading of handwritten archival scans (registers, tables, faint manuscripts); includes an owner review page and cost accounting. See "Handwritten scan reading" below. |
| archival search methodology, evidence templates, integrity checkers, scan downloaders for other portals, research orchestration guide, owner notifications, PDF helpers | planned | See [ROADMAP.md](ROADMAP.md). |

Shared pieces that are useful beyond handwriting, such as the owner review page (`build_review.py`) and the transcript cost tool (`cost_from_transcripts.py`), currently live inside `skills/handwritten-scan-reading/scripts/` so that the skill folder stays self-contained when copied as a plain skill. They are scheduled to become separate skills; see ROADMAP.md.

Everything in this repository is generic and local. It contains no private data. The Yandex Archive downloader needs Node 22+ (see its section below).

## Handwritten scan reading

The first skill reads handwritten archival scans (registers, tables, faint or damaged manuscripts) with Claude, in a way that keeps a human in charge of every uncertain field.

It consists of one skill, one reader agent and a few small scripts:

- prepare a scan: SHA-256 passport, record crops with the column header, gray and contrast (CLAHE) views, sized to Claude's vision limits;
- zoom into unclear and key fields (digits, dates, names, class words) at x3-x4 and more;
- record readings per field with uncertainty notation (`?`, `{a|b}`, `[…]`) and statuses (confident / single / disputed / illegible);
- build a static review page where the owner decides each field (Correct / Fix / Doubt / Illegible / Re-read), with a mandatory validator that fails the build when notes or readings are attached to the wrong field;
- account for cost from Claude Code transcripts, per agent and per actual model.

It is not an OCR engine. The method is a single Opus reader that looks at the image, zooms where it matters, and does not fill gaps from expectations. See `skills/handwritten-scan-reading/references/lessons-learned.md` for what was tried and what failed.

## Requirements (handwriting skill)

- Claude Code (any plan that gives access to an Opus-class model for the reader).
- Python 3.9 or newer. No third-party packages are required.
- Image backend: Pillow (`pip install Pillow`) or ImageMagick (`magick`). With ImageMagick the contrast view is true CLAHE; with Pillow alone it is autocontrast.
- A browser to open the review page (a local file, no server).

## Install

### As a plugin

This repository is also a plugin marketplace. In Claude Code (2.1.275 or later):

```
/plugin install genealogy-research-toolkit --marketplace goldenmaya/genealogy-research-toolkit
```

On older versions, add the marketplace first and then install from it:

```
/plugin marketplace add goldenmaya/genealogy-research-toolkit
/plugin install genealogy-research-toolkit@goldenmaya
```

Update later with `/plugin marketplace update goldenmaya`. Releases are listed on the [Releases page](https://github.com/goldenmaya/genealogy-research-toolkit/releases).

From a local clone (for development):

```
claude --plugin-dir /path/to/genealogy-research-toolkit
```

The plugin provides the skills `handwritten-scan-reading`, `yandex-archive` and `elar-archive` and the agents `scan-reader` and `scan-reader-inherit`.

### As plain skills (no plugin)

Copy the skill folder into a project or your user skills:

```
cp -R skills/handwritten-scan-reading  <your project>/.claude/skills/
# optional: the reader agent
mkdir -p <your project>/.claude/agents && cp agents/*.md <your project>/.claude/agents/
```

The scripts travel with the skill (`skills/handwritten-scan-reading/scripts`), so the copy is self-contained. `examples/` is not part of the skill folder and is not copied; take it from the repository. In the agent files, `<SCRIPTS>` then means `.claude/skills/handwritten-scan-reading/scripts`.

## Finding the scripts directory

`${CLAUDE_PLUGIN_ROOT}` is set for the agent that Claude Code runs, not in your own shell; do not paste it into a terminal. In your shell, set `S` yourself:

```
# from a local clone of this repository (also the plugin --plugin-dir case):
S=/path/to/genealogy-research-toolkit/skills/handwritten-scan-reading/scripts
# installed from a marketplace (look in the plugin cache):
S=$(dirname "$(find ~/.claude/plugins -path '*handwritten-scan-reading/scripts/crop_views.py' | head -1)")
# plain-skill install:
S=.claude/skills/handwritten-scan-reading/scripts      # or ~/.claude/skills/... for a user install
echo "$S" && ls "$S"
```

Inside Claude Code the orchestrator replaces `<SCRIPTS>` in skill and agent text with the real absolute path before running commands or briefing the reader.

## Quick start

```
S=skills/handwritten-scan-reading/scripts          # set this once, see "Finding the scripts directory"
python3 -I $S/scan_passport.py scan.jpg --id R-001 --out work/R-001/passport.json
python3 -I $S/draw_boxes.py scan.jpg work/R-001/boxes.jpg --box 100,1200,2400,320     # LOOK at the result
python3 -I $S/crop_views.py scan.jpg work/R-001 --record 100,1200,2400,320 --header 100,300,2400,200 --margin 60
#   then ask Claude Code: "use the scan-reader agent on work/R-001"
python3 -I $S/zoom.py scan.jpg work/R-001/fields --fields-json work/R-001/out/R-001.json --scale 3 --pad 30 --tones orig
python3 -I $S/build_review.py review-data.json --img-dir work/R-001 --out site --source-md work/R-001/out/R-001.md
open site/index.html                                                                  # owner decides
python3 -I $S/cost_from_transcripts.py ~/.claude/projects/<project-dir>/<session-id>/subagents --label-from-meta
```

To see the review page without any real data, build the synthetic example:

```
python3 examples/make_example.py
python3 -I $S/zoom.py examples/synthetic/placeholder-scan.png /tmp/ex/fields --fields-json examples/synthetic/reader-X-001.json --scale 4 --tones orig
cp examples/synthetic/placeholder-scan.png /tmp/ex/
python3 -I $S/build_review.py examples/synthetic/review-data.json --img-dir /tmp/ex --out /tmp/ex-site --source-md examples/synthetic/reader-X-001.md
```

## Workflow

```
scan -> passport -> locate (draw boxes, EYE CHECK) -> crop (record + header + margin)
     -> ONE Opus reader: whole record, then zoom every unclear/key field
     -> JSON + table with per-field status -> review page (binding validator)
     -> owner decides each field -> decisions as a separate layer -> cost report
```

Details: `docs/workflow.md`.

## Yandex Archive downloader

The skill `yandex-archive` downloads scans of a case on Yandex Archive (yandex.ru/archive) that you are entitled to view, and records a direct link, size and checksum for each. It drives a real, signed-in Chrome and saves only the bytes that the site's own viewer loaded; it makes no requests of its own to image or API endpoints.

### Requirements

- Node 22 or newer (the code uses the built-in `fetch`, `WebSocket` and `node:test`); no packages to install.
- Google Chrome, signed in to Yandex, plus one of:
  - `--via kimi` (default): the Kimi WebBridge extension and its local daemon, which drive your main Chrome;
  - `--via profile`: nothing extra; the tool starts a separate Chrome profile with remote debugging, and you sign in to Yandex once in that window.

### Install

As a plugin (`claude --plugin-dir /path/to/genealogy-research-toolkit`) the skill comes with the plugin. As a plain skill:

```
cp -R skills/yandex-archive  <your project>/.claude/skills/
```

The scripts travel with the skill folder, so the copy is self-contained.

### Finding the scripts directory

```
# from a local clone (also the plugin --plugin-dir case):
S=/path/to/genealogy-research-toolkit/skills/yandex-archive/scripts
# installed from a marketplace (look in the plugin cache):
S=$(dirname "$(find ~/.claude/plugins -path '*yandex-archive/scripts/yadl.mjs' | head -1)")
# plain-skill install:
S=.claude/skills/yandex-archive/scripts      # or ~/.claude/skills/... for a user install
echo "$S" && ls "$S"
```

### Quick start

```
OUT=~/archive-scans/case-1; mkdir -p "$OUT"          # keep it outside any git repository
node $S/test.mjs                                      # offline self-test
node $S/yadl.mjs status                               # bridge and profile state
node $S/yadl.mjs download https://yandex.ru/archive/catalog/<case-id> -r 7 -o "$OUT" --delay 8 >> "$OUT/run.log" 2>&1
node $S/yadl.mjs download https://yandex.ru/archive/catalog/<case-id> -r 95-97 -o "$OUT" --delay 8 --max 20 --full >> "$OUT/run.log" 2>&1
node $S/yadl.mjs download https://yandex.ru/archive/catalog/<case-id>/95 -o "$OUT" --no-ocr --via profile
```

Flags: `-r` scan numbers (`7`, `95-97`, `95,97,100-101`), `-o` output directory, `--full` full size through the viewer's own 1:1 button instead of the preview, `--no-ocr` do not save OCR, `--via kimi|profile`, `--profile-dir` / env `YANDEX_ARCHIVE_PROFILE_DIR` for the separate profile, `--delay`, `--max`, `--overwrite`, `--timeout`. Default pacing is looser for preview (5 s, 50 scans); use `--delay 8 --max 20` as the working rule. The script is not a replacement for reading the case: see the sibling skill `handwritten-scan-reading` for evidence-grade reading of what you download.

### Output

```
<out>/images/<id8>-scan-0095.jpg                       the image, byte for byte
<out>/ocr/<id8>-scan-0095.structuredMarkup.json        OCR markup (navigation only)
<out>/ocr/<id8>-scan-0095.ocr.txt                      OCR text lines (navigation only)
<out>/manifest.json
<out>/run.log                                          you create it with the shell redirect
<out>/SHA256SUMS                                       you create it after the download
```

Manifest fields per scan: `case_id`, `scan`, `url` (direct scan link), `node_id`, `page_title`, `downloaded_at` (UTC), `via`, `files` (`image`, `markup_json`, `ocr_txt`), `image` (`format`, `width`, `height`, `bytes`, `sha256`, `kind` = `preview` or `original`, a masked `viewer_request`, and for `--full` the preview's size and sha256) and `sha256` of every file. Signature, expiry and token values are never written. Yandex overlays a watermark per delivery, so a sha256 identifies one delivery, not the scan.

### Stop conditions

The run stops at once, without retries, on HTTP 401/403/429, a captcha, a sign-in requirement or a redirect to the passport page, a message about restricted access, an unexpected redirect, or no image within the timeout. Saved files stay. The step is handed to you; the tool never bypasses it. It also never presses the viewer's "eye" ("mark as viewed") button.

### Responsible use

- Follow the site's terms of use; download only material you may view, at a human pace, and stop when the site pushes back.
- Never bypass a captcha, a login or an access limit.
- The tool stores no session data, cookies or credentials. A separate profile directory does hold your sign-in: keep it private and out of git.
- Keep scans outside git (`scans/` and `yadl-out/` are ignored here as a safety net) and do not redistribute them.
- Yandex OCR is navigation only; it is not evidence of what a record says or lacks.

### Disclaimer

This project is independent and is not affiliated with, endorsed by or supported by Yandex. The MIT License covers the code and documentation of this repository only; it grants no rights to the scans, images, OCR text or other material you download with it, which remain subject to the rights of the archives that hold them and to the site's terms of use. You alone are responsible for making sure that your use of the site and of any downloaded material is lawful and permitted by those terms. The site may change at any time, and the tool may stop working or behave differently as a result. The software is provided "as is", without warranty of any kind (see [LICENSE](LICENSE)).

## ELAR archive downloader

The skill `elar-archive` saves every file of one case from a regional archive portal built on the ELAR system (file list `StorageFilesList.aspx`, Deep Zoom viewer, tiles from `ImageFile.ashx`). You sign in, open the case's file list in Chrome yourself and click the magnifier of the first file so that the viewer opens (later, after each reload of the list, Claude reopens the viewer with a real mouse click through the extension); Claude pastes `skills/elar-archive/scripts/elar_inpage.js` into that tab through a browser automation tool, starts it as a background job in the page and polls its progress. Files go to the browser's normal download folder; `elar_pack.py` then moves them into a case folder, validates every JPEG, reports missing files and writes `manifest.json` with sizes and SHA-256.

- Guided run: Claude leads a non-technical owner step by step, one action per message: automatic checks (extension, Chrome download settings with the read-only `scripts/elar_check_chrome.py`, disk space, Python version, and on macOS sleep and power with `pmset`), only the failed settings, the archive link, the owner's own sign-in, a proposed case folder, a choice of resolution (native level by default, measured sizes), a two-file pilot with a time, space and cost forecast, the owner's "yes", the run with progress, packing and checks. The final report gives the full absolute path of the case folder, the file count, size, missing files and cost. See "Guided run" in `skills/elar-archive/SKILL.md`.
- Designed and tested with Claude Code and the Claude in Chrome extension only. Requirements: Claude Code with Chrome integration (a direct Anthropic plan and `/login`; see the setup guide), Google Chrome; Python 3.9+ for packing; Node 22+ only for the tests.
- Model: the whole run happens in the normal session. Sonnet 5.5 is enough for this work (browser driving, polling, checks); Opus only for a new or unusual portal. To switch for the session only, type `/model`, choose Sonnet and press `s`; `/model sonnet` typed directly also saves it as the default for new sessions.
- One file at a time (the server serves only the file shown in the viewer), one request per file by default; hard stop on 401/403/429; captchas, sign-in and access messages are handed to you; three files in a row failing with server errors pause the run, and a viewer closed during the run (its file box hidden or gone) stops it within seconds.
- Browser: tested only in Google Chrome (Claude Code's Chrome integration also supports Microsoft Edge, untested here; the settings check reads only Chrome's profile). Pasting the page script by hand into another browser's console is untested. See the "Which browser" section of the setup guide.
- First-time setup for people who are not used to browsers and scripts (Chrome settings, permissions, downloads, sleep, network): [SETUP.md](skills/elar-archive/SETUP.md).
- Long runs slow down on the server side. The file list page needs a periodic reload, and `skills/elar-archive/scripts/elar_cycle.js` does it between files (stop after the current file, save the run's settings and results in the page session, reload, find the file's row on any list page and mark it for Claude's real mouse click that reopens the viewer, resume with the same settings; a hard stop survives the reload). Its tests (`tests/test_cycle.mjs`) run it against a fake page; the live site itself is not tested automatically.
- Testing scope: the pure helpers (`tests/test_inpage.mjs`), the reload cycle (`tests/test_cycle.mjs`), the downloader's run loop with stop after save, hard stops, resume bookkeeping and the level probe (`tests/test_run.mjs`), the packer (`tests/test_pack.py`) and the Chrome settings check (`tests/test_check_chrome.py`) run offline against fakes and synthetic files. The browser-driving code (`step`, `navigateTo`, `run`, `savePage`, the canvas work of the level probe) is otherwise tested only on the live site; the fakes cannot prove the site's timings or responses.
- Choose the native zoom level: the top level of the pyramid is usually an upscale. See `skills/elar-archive/SKILL.md`.
- Same responsible-use rules and disclaimer as for the Yandex Archive downloader: the code is MIT, the scans are not; follow the archive's terms; the project is not affiliated with any archive or with the vendor of the ELAR system.

Known limitations (0.4.1):

- Tested on one regional archive portal; other ELAR portals may differ.
- Open the viewer on the first file yourself (click the magnifier of the first row): on a freshly loaded list a script click was observed to reload the page. After each planned reload during a long run, Claude reopens the viewer with a real mouse click on the row the script marked; this flow (row found, real click, viewer open, resume with the saved settings) was live-tested end to end on lists of up to two pages.
- Lists over two pages (about 300 files) were not tested live.
- The level probe scores three tiles per level and fetches them in parallel (the parallel fetch is not yet timed live); its thresholds come from one site. When the result is ambiguous, the guided run probes another file and lets the measured sizes decide.
- Tested offline only, against fakes: a case with a single file, the stop when the viewer is closed with its own close button (it failed live before this release and was fixed), the pause after three files in a row fail with server errors, and the refusal of long walks with the "next" button.
- The run state and a hard stop live in the archive tab's `sessionStorage`: they are lost if the tab closes; Claude then continues from the last saved file it recorded, and the packer reports any gap.
- Windows and Linux are untested. On macOS, the wording of the folder-access prompt and the iCloud sync check are not yet confirmed in a live run.

## Choosing models

| Stage | Recommended | Notes |
|---|---|---|
| Locate (draft boxes) | Sonnet draft + your eye check | never trust a draft unseen |
| Read | Opus, one in-context reader with zoom | the only validated configuration |
| Mechanical (hash, crop, copy, grep) | scripts, or Haiku | no judgement involved |
| ELAR download | the session's model; Sonnet 5.5 is enough | switch with `/model` (press `s` for this session only; `/model sonnet` also saves the default); Opus only for a new or unusual portal |

Override the reader model: the `model` parameter when spawning `scan-reader` (on an Agent tool call it takes a model alias, `opus|sonnet|haiku|fable`, not a full model ID or `inherit`); the variant `agents/scan-reader-inherit.md` (uses the session model); or edit `model:` in `agents/scan-reader.md` (the frontmatter field also accepts a full model ID such as `claude-opus-5-5`, or `inherit`). Quality caveat: only the Opus in-context reader with zoom was validated. Re-validate any other model on records whose true reading you know before trusting it (`skills/handwritten-scan-reading/references/lessons-learned.md`). No script in this toolkit calls a model, so there is nothing else to configure; the reader's output and the review page record the model that was used.

## Costs

Costs are API list prices, not a share of a subscription limit: on a Pro/Max subscription no money is charged; the subscription's usage limit is used. In the pilots, one in-context reader with zoom cost roughly $2 to $2.6 per record with Opus 5.5 (long contexts are dominated by cache reads), a Sonnet locate draft a few cents, and a blind A + B + adjudicator set several times more. Measure your own with `cost_from_transcripts.py` (dedup by message id; prices from `prices.json`, dated; unknown models are reported without a price, never with a default). Fill in or override prices for models not in the table.

Options: `--since` / `--until` (ISO 8601) count only messages in a time window, for example one run; `--forecast DONE TOTAL` adds a linear forecast (per unit, whole job, remaining, in money and tokens); `--setup-until ISO` with it counts the usage up to that time (for example a pilot's start) once and extrapolates only the usage after it; `--as-model MODEL` prices all usage at another model's rates, labelled as an estimate (the transcripts price each message by the model that ran it); `--json` / `--csv`. Every output has totals per model, per role (main session or subagent) and per agent (transcript file), and the caveat above. A path that does not exist (such as `<session>/subagents` when no subagent ran) is skipped with a warning. The ELAR report format is in `skills/elar-archive/COSTS.md`.

## Limitations

- Validated only on pre-reform Cyrillic registers and similar tables; other scripts and layouts are untested.
- Even the Opus reader makes errors on small digits and class words; the owner's decision is what catches them.
- Vision limits differ by model tier; defaults assume the high-resolution tier (2576 px, 4784 tokens).
- The locate step is semi-manual by design.
- Only a transcript-based cost estimate; the price table can be out of date.

## Privacy

- Never commit private scans, names, emails, tokens or machine paths. `.gitignore` excludes `work/`, `out/`, `site/`.
- Use neutral IDs for scans and keep provenance (archive references, family names) out of the reader's task, the file names and the review page.
- The review page is a static local file; decisions stay in your browser until you export them. If you host it, treat the scans as private.
- The reader sees only what is in its views directory.

## Security

Reader JSON is model output and is treated as untrusted: field ids must match `^[A-Za-z0-9._-]+$`, image paths must be relative with no `..` and must stay inside their folders (`tests/test_path_safety.py`).

## Tests

```
node skills/yandex-archive/scripts/test.mjs
node skills/elar-archive/tests/test_inpage.mjs
node skills/elar-archive/tests/test_cycle.mjs
node skills/elar-archive/tests/test_run.mjs
python3 -I skills/elar-archive/tests/test_pack.py
python3 -I skills/elar-archive/tests/test_check_chrome.py
python3 -I skills/handwritten-scan-reading/tests/test_path_safety.py
python3 -I skills/handwritten-scan-reading/tests/test_cost.py
```

## License

Licensed under the MIT License, see [LICENSE](LICENSE). The license covers this repository's code and documentation, not archival material downloaded or read with it (see "Disclaimer" under the Yandex Archive downloader).
