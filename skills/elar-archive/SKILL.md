---
name: elar-archive
description: This skill should be used when the user asks to "download a case from an ELAR archive portal", "save all scans of a case from the regional archive's file viewer", "download images from StorageFilesList.aspx", "get the full-resolution scans from the Deep Zoom viewer", or mentions an AIS ELAR reading-room site of a Russian regional archive (its "guide to the fonds" pages), its file list with a magnifier "show file" button in each row, ImageFile.ashx tiles, or saving every file of a case with a manifest and checksums. Covers an in-page downloader that runs inside the user's own signed-in Chrome tab, choosing the native Deep Zoom level, and packing the files with a manifest.
version: 0.1.0
---

# ELAR archive scan downloader

Many Russian regional state archives publish their reading room through the "ELAR" information system (a "guide to the fonds" site with paths such as `/Pages/StorageFiles/StorageFilesList.aspx`). A case has a list of storage files; the magnifier "show file" button in a file row opens a modal Deep Zoom viewer (Microsoft Seadragon) that loads image tiles from `/Pages/ImageFile.ashx`. Access is tied to the user's own account and session.

This skill saves every file of one case at the native resolution, using the user's own signed-in Chrome tab, and then moves the files into a case folder with a manifest. The owner of the research stays in charge of every stop.

Designed and tested with Claude Code and the Claude in Chrome extension only.

Scripts live in `scripts/` next to this file; below they are called `<SCRIPTS>`.

- `elar_inpage.js`: the downloader. It runs inside the page (pasted into the tab through Claude in Chrome's JavaScript tool). It exposes `ElarDL.start(opts)`, `ElarDL.status()`, `ElarDL.stopAfterSave()` (finish the file in progress, then stop), `ElarDL.stop()` (stop at once), `ElarDL.results()`, `ElarDL.errors()`, and the native level probe `ElarDL.probeLevels(opts)` with `ElarDL.probeResult()`.
- `elar_cycle.js`: the reload cycle for long runs (`__elarCycle`, see "How it works"). It keeps the run's settings, per-file results and errors in the page's `sessionStorage` across reloads.
- `elar_pack.py`: moves the downloaded files from the browser's download folder into the case folder, validates every JPEG, reports missing indices and writes `manifest.json`. Python 3.9+, standard library only.
- `elar_check_chrome.py`: read-only check of the Chrome download settings (Python 3.9+, standard library only). It reads the profile's `Preferences` file and prints only `prompt_for_download`, the effective download folder and, with `--site`, whether automatic downloads are allowed, blocked or asked for that site. Exit 0 ready, 1 something to fix (listed), 2 file not found or unreadable, or a bad `--site` (no host, invalid port). Chrome rewrites `Preferences` itself some time after a setting changes (wait 10 to 15 s before re-running the check), so the check shows the last saved state; administrator policies are not in that file and are not seen.
- Tests: `node tests/test_inpage.mjs`, `node tests/test_cycle.mjs`, `node tests/test_run.mjs`, `python3 -I tests/test_pack.py`, `python3 -I tests/test_check_chrome.py` (synthetic data only; `test_cycle.mjs` runs `elar_cycle.js` and `test_run.mjs` runs the downloader's run loop, stop after save, hard stops and level probe against a fake page; the live site is not tested automatically).

## What the owner does

Normally Claude leads the owner through everything below, one action per message: see "Guided run". The first-time setup (browser, download settings, permissions, sleep, network) is also written out as a manual reference in [SETUP.md](SETUP.md), in the same order as the guided run.

1. Sign in to the archive site in Chrome with your own account. The tool never signs in for you.
2. Open the case's file list (the page with the table of files and the file count under it). In the guided run Claude opens the viewer itself with the list's own magnifier button; without it, click the magnifier of the first file so the viewer opens.
3. Tell Claude which case it is and where the files should go. Keep that tab alone: do not open another file viewer of the same site in another tab while the run is going (the server tracks one "current file" per session).

If the site asks for a captcha, a new sign-in, or shows an access message, Claude stops and tells you exactly what to do. Claude never orders anything (cart, case requests, paid services) and never fills any form on the site.

## Model

The whole run happens in the normal session, on whatever model the owner picked. Recommendation for Claude Code: Sonnet 5.5 is enough for this work (browser driving, polling, checks); Opus only for a new or unusual portal. To switch for this session only, type `/model`, move to Sonnet and press `s`; typing `/model sonnet` (or Enter in the picker) also saves Sonnet as the default for new sessions (Claude Code documentation, model configuration). Claude shows this recommendation once, in the Step 6 summary next to the cost forecast, when the session runs on Opus. The cost forecast uses the session's model; a figure for another model is an estimate (`--as-model`, see "Cost reports").

## Guided run

The owner may never have changed a browser setting. Claude leads the whole run, step by step, from zero to a finished case folder, and uses the reference sections below ("What Claude does", "How it works", "Choosing the level", "Packing", "Hard rules") instead of repeating them.

How Claude talks to the owner during the guided run:

- Claude speaks to the owner in the owner's language; the example messages below are written in English and are translated as needed, kept as short.
- One action per message, then wait for the answer. Never two requests in one message.
- Links such as `chrome://settings/downloads` do not open by a click in the terminal, and Claude cannot open them in Chrome either: the extension refuses browser-internal pages ("Can't interact with browser-internal or unparseable URLs", observed in a live run). The owner always pastes them. Say: copy the link, paste it into Chrome's address bar, press Enter.
- Never ask for a password. Never click through a certificate warning, a captcha or an access message. Never order anything on the site (Hard rules).
- `<SCRIPTS>` is `${CLAUDE_SKILL_DIR}/scripts` (this skill's folder, substituted by Claude Code for plugin and plain-skill installs alike). `<COST>` is `${CLAUDE_SKILL_DIR}/../handwritten-scan-reading/scripts/cost_from_transcripts.py`: present in a plugin install, and in a plain-skill install when the `handwritten-scan-reading` folder was copied next to this one.

**The check is the memory; ask once, and verify yourself when you can.** Claude stores nothing about the owner's setup, neither in the repository nor elsewhere. On every run Claude first checks itself whatever it can (Step 0, Step 4). If everything passes, it skips the settings walkthrough (Step 1) and goes straight to "send me the archive link". The walkthrough runs only when a check fails, or when the owner asks for it, and then shows only the failed items. The remaining items are raised only when Claude's own read-only check finds a problem, or exactly when the event that needs them happens, never as a list up front:

- extension site access: at the first permission prompt for the archive site (Step 2 or Step 4);
- macOS folder access: only when the destination or the download folder is under a folder macOS protects (`~/Documents`, `~/Desktop`, `~/Downloads`) and Claude's own `ls` there fails (Step 4);
- the iCloud note: only when Desktop & Documents sync is on and the destination is under `~/Documents` or `~/Desktop` (Step 4);
- VPN or a VPN bypass: when the site does not open in Step 2;
- sleep: only when the Step 0 check shows battery power or system sleep turned on; then one yes/no question right after the owner's "yes" in Step 6.

The guided run assumes macOS (`df`, `pmset`, `sips`, `caffeinate`, `~/...` paths). Windows is untested; where simple, the equivalents are: free space `Get-PSDrive -PSProvider FileSystem` (PowerShell), sleep settings `powercfg /query SCHEME_CURRENT SUB_SLEEP`, image size from the file's Properties, keeping awake via Settings, System, Power. Linux is untested.

The steps, in the order they happen:

### Step 0. Start: automatic checks

Claude first notes the start time of the run in UTC (`date -u +%Y-%m-%dT%H:%M:%SZ`); every cost report of this run uses it with `--since`. Then, silently, without asking the owner anything:

| Check | How | Passes when |
|---|---|---|
| Claude in Chrome connected | one `tabs_context_mcp` call (Claude in Chrome's tab context tool) | it returns the tab group without an error |
| Chrome download settings | `python3 -I <SCRIPTS>/elar_check_chrome.py` (profile `Default`; the site is not known yet, so automatic downloads are checked in Step 2) | exit 0 |
| Free disk space | `df -h <download folder>` (the `download_directory` printed by the check script) and `df -h` on the planned destination's volume | at least 2 GB free for now; compared with the case size in Step 6 |
| Python | `python3 --version` | 3.9 or newer |
| Sleep (macOS only, read-only) | `pmset -g batt` (first line: "AC Power" or "Battery Power") and `pmset -g` (the `sleep` line: `0` means the system never sleeps; a number is minutes; a note such as "sleep prevented by ..." only says that some app keeps it awake right now) | passes on AC power with `sleep 0`; otherwise Claude asks the sleep question in Step 6. Never a failure |

Keep the `download_directory` line of the check script: the packer needs it in Step 8.

- Browser tools not connected ("Browser extension is not connected", "No browsers are connected"): most often Chrome is simply not running (as in our live test); otherwise the extension is not installed or not enabled, or it is signed in to a different claude.ai account or organization than Claude Code (Claude Code documentation). Owner step: "Open Chrome (the way you normally start it for the archive site) and check that the Claude extension is on and signed in to the same account as Claude Code. Then type `/chrome` here in Claude Code and choose 'Reconnect extension'. Write 'done'." Retry once. "Receiving end does not exist" means the extension's service worker went idle: only `/chrome`, "Reconnect extension". If the session has no browser tools at all, Chrome integration is off: it needs a direct Anthropic plan (Pro, Max, Ultra, Team or Enterprise) and signing in with `/login` (not an API key), and it is turned on with `claude --chrome` or with `/chrome` (option to enable it by default). Point to SETUP.md, section 1, and stop.
- Check script exit 2 (no `Default` profile, or the file is unreadable): list only the folder names in Chrome's data folder (`Default`, `Profile 1`, ...), never the files' content. With one profile folder, re-run with `--profile "<name>"` and keep that `--profile` for every later run of the check. With several, ask: "Chrome has several profiles. Which one do you use for the archive site? Click the person icon at the top right of Chrome and send me the profile's name." Mapping the shown name to the folder is not covered by the check script (to be checked in a live run); if it stays unclear, skip the script and rely on the walkthrough's manual check.
- Exit 1: keep the listed items for Step 1.

If everything in the table passed, go to Step 2. Otherwise go to Step 1.

### Step 1. Settings walkthrough (only failed items, one at a time)

Manual reference: SETUP.md, sections 2 and 4. Order:

1. "Ask where to save each file" is on (`prompt_for_download: true`), or the download folder does not exist.
   > "Copy this link, paste it into Chrome's address bar and press Enter: chrome://settings/downloads . Turn off the switch 'Ask where to save each file before downloading'. Write 'done'."

   The owner always pastes the link: Claude cannot open `chrome://` pages (the extension refuses browser-internal URLs, observed in a live run). After "done", wait 10 to 15 s (Chrome writes `Preferences` with a delay) and re-run the check script. Still failing after a second re-run: ask the owner to look at the switch again, and consider the wrong profile.
2. Automatic downloads for the archive site are blocked or "ask" (known only after Step 2; the check runs there, the walkthrough item is shown there).
   > "Copy this link into Chrome's address bar: chrome://settings/content/automaticDownloads . Next to 'Allowed to automatically download multiple files' press 'Add', enter <site address> and press 'Add'. Write 'done'."

   Re-run `elar_check_chrome.py --site <origin>` (with the same `--profile` as in Step 0, if one was needed) and confirm `allowed`.

JavaScript is not asked about; it is confirmed by the first JavaScript call in Step 4.

### Step 2. The archive link

> "Send me the link to the archive site: copy the address from Chrome's address bar. The home page or the case's page will do."

Claude checks that it is an `http(s)` address, opens it in a new tab of its own tab group (`tabs_create_mcp`, then `navigate`) and notes that tab's id. It then runs `elar_check_chrome.py --site <origin>` (plus `--profile "<name>"` when Step 0 needed it); if automatic downloads are not `allowed`, it shows Step 1 item 2 now.

- The first browser action on the site may bring a permission prompt ("Claude in Chrome wants to ..."). At that moment, and only then, tell the owner: "Claude Code is asking for permission to work on the archive site. Choose the option that allows actions on this site. Write 'done'."
- The page does not load (it stays blank, or the tab stays a New Tab): "The archive site does not open. Some archive sites do not open through a VPN. If a VPN is on, turn it off or add the site to its exceptions, then write 'done'." (SETUP.md, section 3.)
- Still not loading, and the owner says the VPN must stay on: if your VPN blocks the archive site and you use a bypass (a split-tunnel option of the VPN, or a local proxy that Chrome must be started with), start Chrome that way; a Chrome opened normally from the Dock may go through the VPN and the page stays blank or a New Tab. Message: "If you have a special way to start Chrome so that it bypasses the VPN, quit Chrome and start it that way, then write 'done'." After Chrome restarts, Claude's earlier tabs are gone and the extension may need `/chrome`, "Reconnect extension"; open the link again (this step).
- A certificate warning: tell the owner what Chrome shows; whether to continue is their decision; Claude does not click through.

Stop condition: the site's page is shown in Claude's tab.

### Step 3. The owner signs in and opens the file list

> "I opened the archive site in a new Chrome tab (it is in Claude's tab group). Sign in to your account yourself: I do not need your password, do not send it. Then find the case and open the list of its files (the table of files with the file count under it). Then click the magnifier button of the first file in the list, so that the file viewer opens. When the viewer is open, write 'done'."

Claude waits for "done" and does not poll the tab meanwhile. If the owner opened the case in another tab, ask them to do it in the tab Claude opened: in our runs Claude in Chrome worked only with the tabs of its own group (observed; the Claude Code documentation says the extension collects the tabs Claude opens into a tab group).

### Step 4. Claude orients itself and proposes the folder

Short JavaScript or page-reading calls, printing no ids, URLs or cookies:

- It is an ELAR file list: the path contains `StorageFilesList.aspx`, the page shows the file count, rows have the magnifier "show file" links (the exact selector, with the site's own title text, is `SHOW_FILE` in `elar_cycle.js`). A first successful JavaScript call also confirms that JavaScript is on and site access was granted (a permission prompt here is handled as in Step 2). If it is not an ELAR list, say what is shown and ask the owner to open the case's file list.
- Load the scripts into the tab: both kept in `sessionStorage` under `elarCode` and `elarCycleCode` as in `elar_cycle.js`, then evaluated.
- Read N (the file count), the case title and the archival reference (fond, inventory, case) from the page. Where the reference sits on the page differs between sites (to be checked per site); if it cannot be found, ask the owner for it.
- Make sure the list shows its page 1 before reading the first row: read the pager's current page (`[id$="_pagingControl__tbCurrentPage"]`); if it is not 1, start `__elarCycle.listPage(1)` without awaiting (each page switch took 20 to 45 s on the live site, longer in slow periods) and poll the pager until it shows 1.
- Read the first row's file name: the stem (the name before `NNNN.jpg`) and the number `NNNN`. The packer needs the stem, and `--first <number>` when the first number is not 0 (on the first site tested it was `_0000`); the reload cycle's `openAt`, `openAtAnyPage` and `viewerAt` take the same number as `{ first: <number> }`.
- Count old files with this stem in the download folder (names only). If there are any, ask whether Claude may move them aside; never delete without consent.
- Propose the folder name, for example `F 1 Inv 2 Case 3 <title>` (shortened if long; the packer sanitizes the last component), and a destination: by default Claude proposes `~/Documents/Archive cases/<folder name>`, and the owner may change it. Show the path expanded to the full absolute path:

  > "This is the case '<title>', fond <f>, inventory <i>, case <c>, <N> files. I suggest saving it to the folder: /Users/<name>/Documents/Archive cases/<folder name>. Is that fine? Answer 'yes' or send another folder."

- After the owner's answer, Claude checks the folders itself (read-only) and says something only when a check finds a problem:
  - Folder access (macOS): only when the destination or the download folder is under `~/Documents`, `~/Desktop` or `~/Downloads`, folders macOS protects. Claude runs a harmless `ls` of the destination's nearest existing parent folder and of the download folder. macOS asks this access for the app that runs Claude Code (Terminal, iTerm, VS Code and so on), not for Chrome; Chrome needs access only to its own download folder, which it normally has. If the `ls` fails with "Operation not permitted", or the owner reports a macOS window meanwhile, send: "macOS asks whether <app> may access your <Documents> folder. Press Allow. If no window shows: System Settings, Privacy & Security, Files and Folders, <app>, turn on <Documents>. Write 'done'." Then repeat the `ls`. The exact wording of the macOS window and of the settings path is to be confirmed in a live run. When the `ls` works, say nothing.
  - iCloud: only when the destination is under `~/Documents` or `~/Desktop` and Desktop & Documents sync is on. Indicator (observed on one Mac; to be confirmed in a live run): `~/Library/Mobile Documents/com~apple~CloudDocs/Documents` (or `.../Desktop`) exists; on that Mac it was a link to the home folder. Then one message: "Your Desktop and Documents folders are synced with iCloud, so the case (several GB) will also be uploaded to iCloud. Answer 'keep' or send another folder." Otherwise say nothing.
- The owner has opened the viewer on the first file (Step 3). Claude only checks it, without clicking: the viewer's file box has N items, the selected item is the first file (`__elarCycle.viewerAt(0, { first: <number> })` is true; omit `first` when it is 0) and `seadragonviewer.source` exists. If the viewer is not open, ask the owner to click the magnifier of the first row again.

### Step 5. Level probe, resolution choice and a two-file pilot

- Find the native level N0 with the in-page probe ("Choosing the level"): with the downloader stopped, start `ElarDL.probeLevels({ levels: [<top-2>, <top-1>, <top>] })` without awaiting (top = `seadragonviewer.source.maxLevel`), then poll `ElarDL.probeResult()` until its `status` is `done` or `error`. It returns per level only `{ level, score, w, h }`, plus `suggestedNative`, `threshold` and `ambiguous`. Take `suggestedNative` as N0; when it is null or `ambiguous` is true, probe one more level or another file (`index`) and compare before deciding (13 on the first site tested; check per site).
- Measure the resolution choices on the file the viewer shows (index 0), one after another, each after the previous one finished: `ElarDL.start({ level: <N0>, start: 0, end: 0, download: false })`, then the same with `<N0-1>` and `<N0-2>`. `download: false` fetches and measures only; read `width`, `height`, `bytes` and `renderSeconds` from `ElarDL.results()` after each (a `start` without `resume` clears the previous results). Each level down halves both sides (about a quarter of the pixels); the server's JPEG is saved byte for byte at every level, nothing is re-encoded.
- Show the owner the measured values only, never invented numbers: level, pixel size, MB per file, about that × N for the case, one-line note. Default is the native level. Levels above native are not offered: they are only an upscale ("Choosing the level"). Reference from the first site tested, for orientation only: native level 13, about 4900 × 8200 px and about 5 MB for a single page, more for spreads (case average about 7.8 MB per file); the full reference table is in "Choosing the level". Measure in the pilot.

  > "You can choose the resolution of the files (measured on the first file of this case):
  > | Level | Size, px | Per file | Whole case | Note |
  > |---|---|---|---|---|
  > | <N0> | <W×H> | <m> MB | <M> GB | native resolution, recommended: for reading handwriting and as evidence |
  > | <N0-1> | <W/2×H/2> | <m> MB | <M> GB | half of each side |
  > | <N0-2> | <W/4×H/4> | <m> MB | <M> GB | a quarter of each side; small handwriting may become unreadable |
  > Answer 'default' (native resolution) or a level number."

  Lower levels save disk space and possibly time; the render time at lower levels has not been measured on a full case: show the `renderSeconds` of the measurement as a first indication and say it will be refined on the pilot files. Only these power-of-two steps exist at download time. An arbitrary size (for example 3000 px) would mean resizing after the download, which re-encodes the JPEG and loses quality; it is not part of the tool, mention it only as a limit if the owner asks.
- Run the pilot `ElarDL.start({ level: <L>, start: 0, end: 1 })` at the chosen level L in this session. Poll every minute or two.
- Check the two files: pixel size (`sips -g pixelWidth -g pixelHeight` or any image tool) against the expected level size, file size, a downscaled look at the edges; `navSeconds` and `renderSeconds` from `ElarDL.results()`.
- On failure: wrong size or a short text error instead of the image → stop, re-check the level and that no other tab shows the same site; a hard stop (`status().hardStop`) → the matching row of the Step 7 stops table; a Save dialog or "multiple files" prompt → Step 1 items.

### Step 6. Summary and the owner's "yes"

Claude computes and shows, in one message:

- number of files N, the chosen level L (native or lower, as decided in Step 5) and the pilot's measured pixel size;
- disk space: the pilot's average file size × N at the chosen level (for orientation, at native level 13 on the tested site: about 5 MB for a single page and more for spreads, case average about 7.8 MB; the pilot's measurement counts), and twice that as the need (files land in the download folder first), against the free space from Step 0;
- time: the pilot's (nav + render) seconds per file × N as the lower bound; warn that the server slows down later (on the tested case the render time grew from about 18 s to about 167 s per file during a night), so the real time can be several times longer; give an upper bound of about three times the lower one and say it is a rough guess;
- the cost forecast on the session's model (see "Cost reports", with `--forecast 2 <N>`); when the session runs on Opus, add the recommendation from "Model" right after it, with the estimate for Sonnet (`--as-model claude-sonnet-5-5`, labelled as an estimate);
- one line that the tab group must stay open during the run.

> "Ready to download: <N> files, level <L> (<native | reduced> resolution), page size about <W×H> pixels. It will take about <X> GB (<2X> GB free space needed, <F> GB free). Time: from <T1> to <T2> hours; the server slows down over time. Cost forecast on <model>: <amount> (this is the cost at API prices; on a Pro/Max subscription no money is charged, the subscription's usage limit is used). [On Opus: Sonnet 5.5 is enough for this work; estimate on Sonnet: <amount>. To switch for this session only, type /model, choose Sonnet and press s.] During the download do not type /clear here and do not leave Claude Code: /clear closes Claude's tabs, the archive page included. Start? Answer 'yes' or 'no'."

Do not start without an explicit "yes". Anything else: answer the questions, change the plan, ask again. If the owner switches the model, give the forecast again: an estimate with `--as-model <new model id>` (the usage so far was spent on the old model).

On macOS, right after the "yes", only when the Step 0 sleep check did not pass (battery power, or system sleep not 0), one more question (prefixed with "Please connect the charger." when `pmset` showed battery power):

> "Shall I keep the computer from sleeping during the download? I will start the caffeinate command and stop it at the end. Answer 'yes' or 'no'."

`caffeinate` only with the owner's consent: `caffeinate -i` as a background shell job (`run_in_background`), stopped in Step 8. The answer does not delay the start.

### Step 7. Full run

- Just before the start, note the full run's start time in UTC (`date -u +%Y-%m-%dT%H:%M:%SZ`): the closer cost figure uses it ("Cost reports").
- Start after the pilot with the same settings: `ElarDL.start({ level: <L>, start: 2 })` (plus any other option the pilot used), in this session. Drive the reload cycle (`elar_cycle.js`, "How it works") every 8 to 10 files or when two switches in a row take longer than 60 s, each step a short call, nothing long awaited:
  1. `__elarCycle.prepare()`: returns at once. It lets the file in progress finish with `ElarDL.stopAfterSave()` (that can take minutes), then saves the run and reloads the list page.
  2. Poll `typeof __elarCycle === 'undefined' ? 'reloaded' : __elarCycle.prepareResult` until it says `reloaded` (a reason starting with `error:` means no reload happened).
  3. Re-evaluate the cycle code, `reopen()` and poll `openResult` until `viewer open` (or a reason). `reopen()` finds the row on any list page, clicks it and waits for the viewer to show that file; `: slow site, retrying` in `openResult` means a wait of 240 s expired and is being waited once more.
  4. `resume()`: restarts with the settings saved by `prepare()` (level, mode, end, prefix, pad, download, the run's first file and the rest), after the last saved file.
- Polling is what costs tokens: each check re-reads the conversation. The in-page script itself spends none. Poll every 5 to 10 minutes (10 when the run is steady), never more often than once a minute. Wait with the `Monitor` tool or a background shell job (`run_in_background`), never with a loop of JavaScript calls.
- Progress to the owner: one short message about every 25 files (or about every 30 minutes, whichever comes later): done of N, minutes per file, estimated time left. A cost report about every 50 files.
- Stops for the owner only; on each, stop the downloader with `ElarDL.stopAfterSave()` (the file in progress is finished, not abandoned; after a hard stop it has already stopped), keep what was saved, and send one instruction:

| Stop | Message to the owner |
|---|---|
| Captcha | "The site asks for a captcha. Go to the archive tab in Claude's group, solve the captcha yourself and write 'done'." |
| Sign-in page or session expired | "The site asks you to sign in again. Sign in yourself in the same tab (do not send me the password) and write 'done'." |
| Access or limit message, HTTP 401/403/429 | "The site showed a message about access or a limit: '<text>'. I stopped the download. What to do next is your decision; I will not continue without it." |
| Hard stop `non-image responses` (`status().hardStop`): the site sent an HTML page instead of an image, or two files in a row failed with non-image data | Claude first reads the archive tab (page text or a screenshot) and, if it shows a captcha, a sign-in page or an access message, sends that row's message. Otherwise: "The site stopped sending images. I stopped the download. Look at the archive tab and tell me what it shows; I will not continue without your decision." |
| Save dialog for each file | "Chrome asks where to save the file. Close the window with 'Cancel', then open chrome://settings/downloads and turn off 'Ask where to save each file before downloading'. Write 'done'." |
| "Download multiple files" prompt, or files stop appearing | "Chrome asks for permission to download several files (or files stopped appearing). Press 'Allow'; if you pressed 'Block' earlier, open chrome://settings/content/automaticDownloads and allow the archive site. Write 'done'." |
| "Browser extension is not connected" or "No browsers are connected": Chrome is not running (the case in our live test), the extension is not installed or not enabled, or it is signed in to a different claude.ai account or organization (Claude Code documentation) | "Chrome seems to be closed or the Claude extension is not connected. Open Chrome (the way you normally start it for the archive site), check that the Claude extension is on and signed in to the same account as Claude Code, then type /chrome here and choose 'Reconnect extension'. Write 'done'." |
| "Receiving end does not exist": the extension's service worker went idle during a long session | "The connection to the Chrome extension dropped. Type /chrome here in Claude Code and choose 'Reconnect extension'. Write 'done'." |
| Claude's tab group or the archive tab is gone | "The archive tab was closed. Send me the archive link again; I will continue from the last saved file." Then Step 2 to Step 4 again (sign-in, file list, viewer) and resume with `ElarDL.start({ ..., start: <last saved + 1>, runStart: <the run's first file> })` using the settings of this run; the packer reports any gap. |

  After "done", re-run the relevant check and resume with the reload cycle from the last saved file.

### Step 8. Pack, verify, clean up

- Run the packer ("Packing") with `--downloads "<download_directory printed by elar_check_chrome.py>"`, `--dest` from Step 4, `--count N`, `--first <number>` when the first file's number was not 0, and `--level L` (the chosen level). Use `--min-long` a bit under the long side measured at that level in Step 5, for example about 75% of it: ELAR normalizes every file's long side, so one value fits single pages and two-page spreads (on the first site at level 13 the long side was about 8192 px, so 6000; one level lower about half of that). `--min-side` is optional; if used, take about 40 to 50% of the smaller short side measured, or keep the default 1000: a short-side value taken from file 0 alone rejects single pages when file 0 is a spread. It prints `dest: <folder>`, the final folder after sanitizing.
- Verify: exit code 0; `manifest.json` has `complete: true` and `received_files == N`; `skipped_existing` and `unexpected_indices` are empty or absent; no two files share a SHA-256 (`python3 -I -c 'import json,sys,collections; m=json.load(open(sys.argv[1])); c=collections.Counter(f["sha256"] for f in m["files"]); print([h[:12] for h,n in c.items() if n>1])' "<folder>/manifest.json"` prints `[]`); files that needed a repeated navigation are checked against their neighbours ("What Claude does", item 4). Missing or invalid files: re-run the downloader for those indices, then pack again. Files re-downloaded because they did not match their page: pack with `--overwrite`, otherwise the valid old file in the case folder is kept and the new download is only listed in `skipped_existing`; `--overwrite` replaces every file that has a valid new download, so first make sure the download folder holds no other copies of this case's files.
- Clean up: `ElarDL.stop()` if anything runs; remove the `sessionStorage` keys (`__elarCycle.cleanup()`, or remove `elarCode`, `elarCycleCode`, `elarCfg`, `elarLast`, `elarDone`, `elarErrors`, `elarSeen`, `elarLog`, `elarOpen`); close the tabs Claude opened (tell the owner first, the owner may want to keep the archive tab); stop `caffeinate` and any background job or monitor.

### Step 9. Final report to the owner

The report must contain the full absolute path of the case folder, the number of files, the total size, the chosen level with its measured pixel size, the manifest path, missing or invalid files and the cost. For the path, take the `dest:` line of the packer and expand it (`python3 -I -c 'import os,sys; print(os.path.realpath(os.path.expanduser(sys.argv[1])))' "<dest>"`); never show `~`.

> "Done. The case is saved in the folder:
> /Users/<name>/Documents/Archive cases/<folder name>
> Files: <received> of <N>, total size <S> GB. Resolution: level <L> (<native | reduced>), pages about <W×H> pixels, about <m> MB per file. List of files with checksums: /Users/<name>/Documents/Archive cases/<folder name>/manifest.json. Missing: <none | numbers>. Damaged: <none | numbers>. Cost: <report> (this is the cost at API prices; on a Pro/Max subscription no money is charged, the subscription's usage limit is used)."

### Cost reports

At the pilot summary (Step 6), about every 50 files, and at the end, Claude runs:

```sh
python3 -I <COST> ~/.claude/projects/<project dir>/${CLAUDE_SESSION_ID}.jsonl \
    ~/.claude/projects/<project dir>/${CLAUDE_SESSION_ID}/subagents --since <start time from Step 0>
# forecast after the pilot or mid-run: add  --forecast <files done> <N>
```

- `${CLAUDE_SESSION_ID}` is the current session's id, substituted by Claude Code in skill text. `<project dir>` is the session's working directory with path separators and other non-alphanumeric characters (non-Latin letters too, as observed) replaced by `-`; confirm the file exists (`ls`) before running. The `subagents` folder exists only if a subagent ran; a missing folder is skipped with a warning. If unsure which file is this session's, say so rather than report another session's cost.
- Show the tokens in full detail (input, output, cache write, cache read), per model and per agent, and the money figure, always with the caveat: "this is the cost at API prices; on a Pro/Max subscription no money is charged, the subscription's usage limit is used". The report format is in [COSTS.md](COSTS.md).
- `--forecast` is linear over everything since `--since`, so after a two-file pilot it also multiplies the one-time setup dialogue and level probe and overstates the total; say so. The second, closer figure, once a few cycles have run: `--since <full-run start from Step 7> --forecast <files done since then> <N - 2>` (the two pilot files are not part of the full run) gives the cost of the full run; add the cost before it (`--since <start time from Step 0> --until <full-run start>`) for the whole job.
- Another model: the transcripts price every message by the model that actually ran it, so a forecast for a different model cannot be read from them. Add `--as-model <model id>` (for example `claude-sonnet-5-5`): it prices all the usage at that model's rates from `prices.json` (or a `--price` override) and labels the output ESTIMATE. It assumes the same token counts, which another model would not reproduce exactly; say so.

## What Claude does

1. Check the viewer is open: the file combo box has the expected number of files, and `seadragonviewer.source` exists.
2. Paste the whole `elar_inpage.js` into the page in one call, then start it without awaiting:

   ```js
   ElarDL.start({ level: 13 })                      // all files, default single-request mode
   ElarDL.start({ level: 13, start: 0, end: 1 })    // pilot: the first two files, at the chosen level
   ```

   The call returns at once; the run is a background promise in the page. Poll with short calls (`ElarDL.status()`), at most once a minute or two. Never run long synchronous loops or long awaits through the JavaScript tool: the tab freezes, and the tool timed out after about 45 s in our runs (observed).
3. After a pilot of two files, look at them: pixel size (`sips -g pixelWidth -g pixelHeight` or any image tool), a downscaled copy for garbage at the edges, and, in tiles mode, the seams.
4. After the run, list the files that needed a repeated navigation (`retriedNavigation` in `ElarDL.results()`) and the files that failed (`ElarDL.errors()`); both are kept across reload cycles. The in-page log (`__elarDL.log`) keeps only the last 200 lines, so do not rely on it for the whole run. Check the retried files and their neighbours against the page or leaf number on the image; re-download any mismatch and pack again with `--overwrite` (otherwise the packer keeps the old file in the case folder and lists the index in `skipped_existing`).
5. When all files are in the download folder, run the packer (below). Re-run the downloader for missing indices (`start`/`end`), then the packer again; it counts files already in the case folder and replaces a broken one there with a good new download; a valid one only with `--overwrite`.
6. At the end: `ElarDL.stop()` if anything is still running, close the viewer only if the owner wants the tab back on the file list, close any tab you opened yourself.

### Options of `ElarDL.start`

| Option | Default | Meaning |
|---|---|---|
| `level` | 13 | Deep Zoom level to save; clamped to the pyramid's top level |
| `mode` | `'single'` | `'single'`: one request for the whole level image, the server's JPEG saved byte for byte. `'tiles'`: fetch the viewer's own tile grid, stitch on a canvas, re-encode as JPEG `quality` |
| `start`, `end` | 0, last | file indices (0-based, viewer order), inclusive |
| `prefix`, `pad` | `''`, 4 | output name `prefix + zero-padded index + .jpg`; empty prefix keeps the viewer's file name |
| `concurrency` | 4 | parallel tile requests in tiles mode |
| `tileRetries` | 3 | retries per request, with 2, 4, 8 s back-off |
| `pageAttempts` | 2 | a failed file is retried once after re-navigating to it |
| `navTimeoutMs`, `tileTimeoutMs`, `singleTimeoutMs` | 300 s, 120 s, 300 s | file switch, one tile request, whole level image. An expired file switch wait is logged `slow site, retrying` and waited once more (`status().slowWaits`); then only that file fails |
| `settleMs` | 500 | pause after a switch before the index and file id are re-checked |
| `download` | true | false fetches and measures only |
| `resume` | false | keep the files done and the errors of this run and skip the done files (`__elarCycle.resume()` sets it and restores both after a reload) |
| `runStart` | `start` | first file of the whole run, for `status().total`; kept across resumes and saved by `prepare()` |
| `nonImageFiles` | 2 | hard stop after this many files in a row failed with non-JPEG data |
| `pollMs`, `retryBaseMs`, `failPauseMs` | 500, 2000, 5000 | poll interval during a file switch, request retry back-off base, pause after a failed attempt (tests set them low) |

`ElarDL.status()` returns only numbers and statuses (files done, `total` of the whole run range, current index, errors, retries, last size, `stopAfterSave`, `hardStop`, and `nonImage`: kind, content type, length and HTTP status of the last non-image response, never its body); `ElarDL.results()` returns names, sizes and timings; `ElarDL.errors()` returns the index and message of each file that failed and has not been saved since. None of them returns ids or URLs.

## How it works

- The server serves tiles only for the file currently shown in the viewer of this session; a request for another file's id returns HTTP 200 with a short text error instead of an image. Files are therefore processed strictly one after another.
- Navigation uses the viewer's own buttons ("next", "previous", "first", "last"), clicked through the DOM. The file is considered switched when the DevExpress combo box shows the expected index and the viewer works on a new file id. The id is taken from the viewer's tile source (`seadragonviewer.source.getTileUrl`) or, faster, from the first tile the viewer itself requests after the click (an `img` resource timing entry): the tile source can lag a minute or more behind the switch, while the viewer starts loading the new file's tiles within seconds. Resource timing alone is not enough: a revisited file's tiles come from the memory cache and produce no entries. Do not use the combo box's `SetSelectedIndex`: it does not reliably switch the file.
- A file id is accepted only if it is new in this run or was seen before for the same index; an id already seen for another index (a late tile request of a previous file, or a lagging tile source) is rejected. After a short settle pause (`settleMs`) the index is read again, and after the image arrived the index must be unchanged and the tile source must not name an unseen file. When restarting in the same page with `resume: true`, the map of seen ids (`__elarDL.seenIds`, id to index) is kept; seed it with the ids of files already saved if they were downloaded by an older version.
- In single mode only the long side of the image is checked against the level (the tile source may still describe the previous file; ELAR normalizes each file's long side to the same declared value). Tiles mode needs the exact size and waits for the tile source to switch.
- File indices are the viewer's combo box order, which covers the whole case regardless of which page of the file list is shown (the list pages 150 rows). Use `start`/`end`, `prefix` and `resume` only with these viewer indices. File names come from the site: on the first site tested the first file was named `..._0000.jpg`, so the number in the name equalled the viewer index. This is an observation from one site, not a rule: Claude reads the first row's number in Step 4 and passes `--first` to the packer when it is not 0, and the reload cycle finds a row by the viewer's own file name, not by the index.
- Each saved file records `navSeconds` (switching files, the site's callback) and `renderSeconds` (the server rendering the level image); on the first site tested, on a fresh page, they were about 10 to 30 s and about 18 to 40 s per file across observations. The viewer stays on a file while its image is rendered; a pipeline that switches to the next file early is not possible, because the server then refuses high-level requests for the previous file.
- The pyramid is declared per file by the viewer's tile source (`dimensions`, `maxLevel`, `tileSize` 800, `tileOverlap` 1). The declared size is nominal: the long side is typically 16384 at level 14. The real size at level L is the declared size divided by 2^(maxLevel - L); the server rounds down and the last row or column can be one pixel shorter than the ceil formula. Requests outside the grid still return 200 with filler, so the grid is computed, never probed.
- Single mode asks the same endpoint for tile (0, 0) with `tileSize` set to the next power of two above the level's long side, and checks that the returned JPEG has the expected size (within 1 px) and ends with an EOI marker. It is one request per file instead of dozens, and nothing is re-encoded. Tiles mode exists as a fallback in case a site rejects large tile sizes.
- In tiles mode the tile (x, y) is drawn at `x*tileSize - overlap` (0 for the first column), so the overlap pixel is drawn over identical content; the canvas size is the sum of the tiles' net extents, measured from the JPEG headers. A tile whose size does not match the grid stops that file.
- Long runs slow down: switching files goes from 10 to 25 s on a fresh page to 90 to 190 s about ten files later. Closing the viewer with its own close button and reopening it does NOT help (tested: the server stayed slow). What helps is a reload of the file list page (URL without the `#...` fragment). `scripts/elar_cycle.js` (`__elarCycle`) makes that a short cycle driven by Claude between files: `prepare()` (returns at once; lets the file in progress finish with `ElarDL.stopAfterSave()`, then saves the run's settings, per-file summaries, errors, seen ids and the viewer's own name of the file to reopen in `sessionStorage` and reloads; poll `prepareResult`), `reopen()` (find that file's row on the list, page by page, and click its magnifier; poll `openResult`), `viewerAt()` (the viewer shows that file), `resume()` (restore everything and restart after the last saved file with the same settings). Do it every 8 to 10 files or when two switches in a row take longer than 60 s. Do not use `location.reload()` while the URL has a fragment: it once led to a different page. Page state does not explain the slowdown (heap, DOM size, storage and image counts stay flat), and the server may be slow regardless of resets, so measure before blaming the page. Measured on the tested case: the server's render time of the level image (`renderSeconds`) also grew during the night, from about 18 s to about 167 s per file, independent of the page; an attempt to clean the page in place (without a reload) gave no speed-up, and page memory and storage stayed flat. The 18 to 40 s figure above is the fresh-page value.
- Lists longer than one page: the list shows 150 rows per page. `reopen()` (and `openAtAnyPage(idx)`) start at page 1 and use the pager's own "forward" button until the row is found, at most 50 pages; the table is refreshed by a callback, not a page load, and the last row of page 1 is repeated at the top of page 2. Each page change took 20 to 45 s on the live site on a normal day, plus a settle pause of about 4 s, so these calls are started without awaiting and `__elarCycle.openResult` is polled: `'clicked'`, or a reason starting with `row not found`. `openAt(idx)` alone clicks only on the page shown. When the list starts on a later page, `openAtAnyPage` first switches to page 1 and stops with `error: list page 1 not reached (...)` if that fails, instead of searching the wrong page. After `openAt` or `openAtAnyPage` returns `'clicked'`, the viewer appeared 18 to 46 s later on the live site (its file box was still empty at 18 s): poll `viewerAt(idx)` for up to the viewer wait (`timing.viewerWaitMs`, 240 s), once more if the site is slow; `reopen()` does this itself. After opening, `viewerAt(idx)` checks that the combo box selects the file and that the selected item is that file: by the saved name when one is known, otherwise by its number, idx + `first` (`{ first: <number> }`, default 0). `reopen()` also waits for the viewer to show the file and ends with `openResult` `'viewer open'` or a reason. A list page with fewer than 150 magnifier rows is taken as the last page. Row matching opened file 0005 on page 1 and file 0170 on page 2 correctly on the live site.
- Observed site timings, fresh page vs slow periods (the overnight run): file switch in the viewer about 10 to 30 s vs up to about 190 s; server render of the level image about 18 to 40 s vs up to about 167 s; list page switch 20 to 45 s (fresh); viewer shown 18 to 46 s after the magnifier click (fresh); opening file 170 on page 2 took about 110 s in total. The waits are sized for the slow periods and all configurable: `navTimeoutMs` 300 s and `singleTimeoutMs` 300 s (`ElarDL.start` options), and in `__elarCycle.timing` a list page switch up to `pageWaitPolls` times `pollMs` = 240 s (15 s was too short and gave `page not reached`) and the viewer up to `viewerWaitMs` = 240 s. An expired wait is reported as `slow site, retrying` and waited once more, never clicked again (a second click would move one more file or page); only then does that step fail (the file is retried or recorded in `errors()`; the run goes on). If the viewer's file box stays empty after a click (the click came too early after the reload), close the viewer and load the list URL again; wait about 3 s before the first click. Fallback: open the viewer on the last file of page 1 and let `ElarDL.start` walk forward with the "next" button.
- Stop between files with `ElarDL.stopAfterSave()` (what `prepare()` uses): the file in progress finishes (saved, or failed after its attempts) and the run stops before the next one. `ElarDL.stop()` stops at once: a file switch in progress is abandoned (logged as `attempt 1: stopped`) and the minutes already spent are lost; keep it for the end of the run or an emergency.
- Any HTTP 401, 403 or 429 is a hard stop for the whole run. So is an HTML document instead of an image (a sign-in page, a captcha or an access message served with HTTP 200), and two files in a row that failed every attempt with non-JPEG data: `status().hardStop` is then `'non-image responses'` and `status().nonImage` shows the kind (`html`, `text`, `other`), content type, length and HTTP status of the last such response, never its body. The body decides, not the content type alone: whether the site's short text error (the normal answer for a file not shown in the viewer, retried) is labelled `text/html` is not known yet (to be checked in a live run).
- A file that failed and was saved later (for example after a resume) is removed from `errors()`. `status().total` counts the whole run range, from the run's first file (`runStart`, kept across resumes and reloads) to `end`.
- The file is handed to the browser's normal download through a temporary `blob:` link; the link is revoked after a minute and canvases are released after every file. If Chrome asks where to save each file or asks to allow multiple downloads, stop and ask the owner: those are the owner's browser settings.

## Choosing the level

Deep Zoom levels above the scan's native resolution are upscaled by the server and only add bytes. To find the native level, take one 800 px tile from the same place at levels L-1, L and L+1, and for each compute the mean absolute difference between the tile and the same tile shrunk to half size and enlarged back (a canvas `drawImage` round trip). A level that is only an upscale of the one below scores close to the interpolation floor (about 0.7 on 8-bit gray in the first site tested); a level with real detail scores clearly higher (1.3 to 2.2 there; 4 to 5 one level lower). The native level is the highest one clearly above the floor.

`ElarDL.probeLevels({ levels: [...], index?, threshold? })` does this in the page: one tile of the viewer's tile size (800 px) from the middle of the image per level, the half-size round trip on a canvas, and the score from `ElarCore.meanAbsDiff` (mean absolute difference of the gray values). It refuses while a run is going; start it without awaiting and poll `ElarDL.probeResult()`. With `index`, the viewer first moves to that file. The result has only `{ level, score, w, h }` per level, `suggestedNative`, `threshold` and `ambiguous`; no ids or URLs. Rule (`ElarCore.suggestNative`): the suggested native level is the highest probed level whose score is at least the threshold, 1.0 by default (between the upscale floor of about 0.7 and the 1.3 or more of a level with real detail on the first site tested); `ambiguous` is true when any score lies between 0.8 and 1.25 times the threshold; `suggestedNative` is null when no level passes. The floor and the threshold come from one site: when the result is ambiguous, probe another file or one more level and compare.

On the first ELAR site tested the pyramid's top level (14) was a pure 2x upscale for both single pages (about 4900 x 8200 px at level 13) and two-page spreads (about 8200 x 6300 px at level 13), so level 13 was native.

Reference example, measured on the live site on one native single page (file 170 of the tested case; the site was slow at that moment, navigation 59 to 98 s):

| Level | Size, px | File | Render |
|---|---|---|---|
| 13 (native) | 4879 x 8191 | 4.7 MB | 26 s |
| 12 | 2439 x 4095 | 1.75 MB | 17 s |
| 11 | 1219 x 2047 | 0.53 MB | 7 s |

Lower levels rendered faster (confirmed on this one file only). The fully downloaded 201-file case averaged about 7.8 MB per file at level 13: spreads are larger than single pages. Check per site and, when cases were scanned differently, per case. Level sizes for a declared `W x H` and top level `M`: `ceil(W / 2^(M-L)) x ceil(H / 2^(M-L))`.

Probe only while the downloader is stopped: while it is switching files the server already treats the next file as current, and high-level requests for the file still shown fail with the text error (low levels, about 10 and below, are served regardless).

## Packing

```sh
S=<SCRIPTS>
python3 -I "$S/elar_pack.py" --downloads "<download_directory printed by elar_check_chrome.py>" \
    --stem "<file name before the number>" --count <N> --first <number of the first file, if not 0> \
    --dest "<case folder>" --title "<case title>" --source "<URL of the file list>" --level 13 --min-long 6000
```

- Files named `<stem>NNNN.jpg`, and browser duplicates `<stem>NNNN (k).jpg`, are taken from the download folder; the newest valid copy wins. Other files are left alone.
- Every file must be a complete JPEG (SOI, SOF, EOI) of at least `--min-long` px on its longer side (recommended: ELAR normalizes the long side) and, when given, `--min-side` px on its shorter side. Files already in the case folder are checked the same way; a broken or too-small one is replaced by a valid new download of the same number. A valid one is replaced only with `--overwrite`; without it the new download stays in the download folder and its index is listed in `skipped_existing`.
- The last component of `--dest` is sanitized for the file system (reserved characters become `_`, non-Latin letters are kept, NFC normalization).
- `--dry-run` reports only: it creates no folder, moves nothing and writes no manifest.
- `manifest.json`: source URL, title, level, declared and received counts, `complete`, missing indices, invalid files, distinct pixel sizes, total bytes, `skipped_existing`, `unexpected_indices` (numbers outside the declared range, when there are any), and per file the name, width, height, bytes and SHA-256, with the UTC time.
- Output: one JSON line (declared and received counts, `complete`, missing indices, pixel sizes, total bytes, `skipped_existing`, and `unexpected_indices` when there are any), a line with the invalid files when there are any, a note when `skipped_existing` is not empty, and `dest: <folder>`.
- Exit codes: 0 complete, 1 missing or invalid files, 2 argument or file system error (one line starting with `error:`, no usage text, no traceback).

## Hard rules

1. Work only in the owner's own signed-in tab. Do not open a second viewer of the same site in parallel and do not run two downloaders at once.
2. Stop on a captcha, a sign-in page, an access or limit message, or HTTP 401/403/429. Keep what was saved and hand the exact step to the owner. Never bypass any of these.
3. Never print or log file ids, tile URLs, cookies or session data. The in-page code keeps ids only inside the page: in memory, and during a reload cycle in the page's own `sessionStorage` (`elarSeen`), which `__elarCycle.cleanup()` removes; status calls return numbers only. If the automation tool blocks output as cookie or query-string data, do not try to get it out another way.
4. Keep the load small: one file at a time, at most 4 parallel requests in tiles mode, one request per file in single mode.
5. Do not order copies, add cases to a cart, file requests or complaints on the site.
6. Store the scans outside git; do not redistribute them unless the owner decides to and the archive's terms allow it. Each scan carries the archive's watermark.

## Common mistakes

- Taking the nominal pyramid size (for example 10001 x 16384) as the scan size: it is per file and nominal.
- Downloading the top level: it is usually an upscale.
- Fetching tiles for a file other than the one shown in the viewer: the server answers 200 with a text error, not an image.
- Waiting for the viewer's tile requests to detect navigation: cached files never produce them.
