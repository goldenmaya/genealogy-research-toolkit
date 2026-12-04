# Changelog

## 0.4.0 (2026-12-04)

- New skill `elar-archive`: a scan downloader for regional archive portals built on the ELAR system. `scripts/elar_inpage.js` runs inside the user's own signed-in Chrome tab and saves each file at its native Deep Zoom level; the default single-request mode asks the server for the whole level image in one request and saves the JPEG byte for byte (a tiles mode is the fallback). `scripts/elar_cycle.js` (`prepare`, `reopen`, `openAtAnyPage`, `openAt`, `listPage`, `viewerAt`, `resume`, `cleanup`) reloads the file list page between files for long runs: it keeps the run's settings, per-file results and errors in the page session, finds the file's row by the viewer's own file name on any list page, and resumes with the same settings. `scripts/elar_pack.py` (Python 3.9+, standard library only) moves the files into a case folder, validates every JPEG (also files already in the case folder, replacing a broken one with a good new download) and writes `manifest.json` with SHA-256. Tests: `node skills/elar-archive/tests/test_inpage.mjs`, `node skills/elar-archive/tests/test_cycle.mjs` (fake page), `python3 skills/elar-archive/tests/test_pack.py`. Beginner setup guide: `skills/elar-archive/SETUP.md`.
- `elar-archive` guided run: the skill leads a non-technical owner one action per message from automatic checks to the final report with the full absolute path of the case folder; settings walkthrough only for failed checks (nothing stored, the check is the memory), and the items Claude cannot check in advance (site permission, macOS folder prompt, VPN, sleep) raised only when they come up; resolution choice from measured levels (native by default); pilot summary with time, space and cost forecast and the owner's "yes"; cost report via cost_from_transcripts.py. The whole run happens in the normal session; recommendation for Claude Code: Sonnet 5.5 (`/model sonnet`), Opus only for a new or unusual portal. New read-only `scripts/elar_check_chrome.py` (Chrome download settings and automatic downloads per site from the profile's `Preferences`; test `python3 skills/elar-archive/tests/test_check_chrome.py`). SETUP guide ordered like the guided run, with the Chrome integration requirements and troubleshooting from the Claude Code docs.
- `cost_from_transcripts.py`: `--since` / `--until` (time window) and `--forecast DONE TOTAL` (linear forecast in money and tokens); totals per model, per role (main session or subagent) and per agent in text, CSV and JSON; the API-price caveat (no money is charged on a Pro/Max subscription, the usage limit is used) in every output; a missing path is skipped with a warning (exit 2 only when no transcript is left). New `skills/elar-archive/COSTS.md` defines the cost report of an ELAR run.
- Corrected: the Agent tool's `model` parameter takes a model alias only, not a full model ID or `inherit` (README, `agents/scan-reader.md`, `handwritten-scan-reading` SKILL.md); a full ID goes in the agent's `model:` frontmatter.
- Plugin icon (`.claude-plugin/icon.png`, 1024 px; source in `docs/assets/icon-source.svg`): a loupe over a register cell with the pre-reform letter yat.

## 0.3.0 (2026-12-03)

First public release. It includes everything from 0.1.0 and 0.2.0, which were never released separately.

- New skill `yandex-archive`: a Yandex Archive scan downloader (`scripts/yadl.mjs`, Node 22+, no dependencies) with English documentation. Two modes (preview, and `--full` through the viewer's own 1:1 button), two drivers (`--via kimi`, `--via profile`), a manifest with sha256, output split into `images/` and `ocr/`, pacing, and hard stops on 401/403/429, captcha and login. It saves only what the viewer itself loads and makes no requests of its own.
- The separate-profile directory and Chrome path are configurable (`--profile-dir`, `YANDEX_ARCHIVE_PROFILE_DIR`, `CHROME_BIN`, `KIMI_WEBBRIDGE_BIN`) with OS-aware defaults.
- Offline tests with synthetic ids (`node skills/yandex-archive/scripts/test.mjs`).
- `.gitignore` excludes `scans/` and `yadl-out/`.
- README: a disclaimer for the Yandex Archive downloader (no affiliation with Yandex; the license covers the code only, not downloaded material; the user is responsible for complying with the site's terms). LICENSE copyright holder set to goldenmaya.
- The repository is also a plugin marketplace (`.claude-plugin/marketplace.json`, marketplace `goldenmaya`); README has one-line install instructions. `plugin.json` gains `author`, `homepage` and `repository`.

## 0.2.0 (not released separately, part of 0.3.0)

- Added MIT LICENSE.
- Repository and plugin renamed from `archival-htr-toolkit` to `genealogy-research-toolkit`: the scope widens from handwriting to genealogical research in general; scan reading is the first skill.
- README restructured: toolkit overview and skill list first, handwriting skill as its own section.
- Added ROADMAP.md with planned skills and tools (search methodology, evidence templates, integrity checkers, downloaders, orchestration guide, notifications, PDF helpers).
- Review page builder and cost tool deliberately stay inside `skills/handwritten-scan-reading/scripts/` so the plain-skill copy remains self-contained; their move into separate skills is planned (see ROADMAP.md).

## 0.1.0 (not released separately, part of 0.3.0)

- First extraction from a private genealogy project: one skill covering the whole scan-reading cycle, a single in-context reader agent, helper scripts, a generic review page generator, and cost accounting from Claude Code transcripts.
- Review builder: mandatory binding validator (B1-B8), strict Markdown table parser, path-traversal protection, tests.
- Cost script prices per actual model from a dated table; unknown models are reported, never defaulted.
- Agents `scan-reader` (opus) and `scan-reader-inherit` (session model).
