# Before the first run: setup checklist

Normally you do not need to read this. Claude leads you through these steps itself in a guided run, one action per message: it first checks what it can by itself, shows you only the settings that need fixing, then asks for the archive link, and raises the remaining items only when they come up. This checklist is the manual reference for the same steps, in the same order as the guided run (see "Guided run" in [SKILL.md](SKILL.md)).

The settings are done once. On later runs Claude checks them again by itself and, if everything passes, goes straight to "send me the archive link". Nothing about your setup is stored; the check itself is the memory.

This guide is for a person who has never worked with browser settings or scripts. Menu names can differ slightly between Chrome versions; if you cannot find an item, use the search box at the top of Chrome's Settings page. Links such as `chrome://settings/downloads` do not open by a click in the terminal, and Claude cannot open them in Chrome either (the extension refuses browser-internal pages, observed in a live run): you always copy the link, paste it into Chrome's address bar and press Enter.

The guide assumes macOS. Windows is untested; the Chrome settings are the same, and the few system steps are noted where simple.

What the tool does, in one paragraph: Claude runs a small script inside your own signed-in Chrome tab. The script saves the scans of one case one by one into Chrome's download folder, then Claude moves them into a case folder and writes a `manifest.json` with sizes and checksums. At the end Claude tells you the full path of that folder. You sign in and make the decisions; Claude never asks for your password.

Designed and tested with Claude Code and the Claude in Chrome extension only.

## Which browser

- Use Google Chrome. Claude Code's Chrome integration also supports Microsoft Edge (and, per the Claude Code documentation, connects in other Chromium-based browsers), but this tool was tested only in Chrome, and the settings check `elar_check_chrome.py` reads only Google Chrome's profile.
- The page script itself is plain JavaScript. In principle it could be pasted by hand into the developer console of another browser; Firefox and Safari differ more in their download prompts. This is untested: Claude cannot watch or restart the script there, and you would have to set the download options (no Save dialog, multiple downloads allowed) the same way in that browser.

## Before you send the link (Claude checks these first)

### 1. What you need
- Google Chrome (see above).
- Claude Code with Chrome integration: the Claude in Chrome extension (version 1.0.36 or later) installed in Chrome; a direct Anthropic plan (Pro, Max, Ultra, Team or Enterprise); Claude Code signed in with `/login`. With an API key or a long-lived token from `claude setup-token`, Claude Code keeps Chrome integration off. It is not available through third-party providers such as Amazon Bedrock.
- Turn the integration on: start Claude Code with `claude --chrome`, or type `/chrome` in Claude Code and choose the option that turns Chrome on by default.
- Python 3.9 or newer, for packing the files and for the read-only checks. To check: open Terminal, type `python3 --version` and press Enter. On a Mac without it, macOS may offer to install the "command line developer tools", which include Python 3: press Install and wait until it finishes. Otherwise install Python 3 from python.org (the macOS installer). Windows is untested: the python.org installer.
- An account on the archive site that can open the case's scans.
- Free disk space. At the native level on the tested site a single page was about 5 MB and spreads more; the tested case of 201 files was 1.56 GB (about 7.8 MB per file on average). Claude measures your case in the pilot. Plan for twice the size of the case: files first land in the download folder and are then moved into the case folder.

How Claude checks: it asks the extension for its tabs, lists your Chrome profiles by folder and display name and picks the one used last (it asks you only when that is unclear), reads that profile's download settings with a read-only script (`elar_check_chrome.py`, which prints only the download settings, nothing else from your profile), checks the Python version and looks at the free disk space.
If the extension is not connected: first make sure Chrome is running (the most common cause in our live test), then that the Claude extension is enabled in Chrome (`chrome://extensions`) and signed in to the same claude.ai account and organization as Claude Code; then type `/chrome` in Claude Code and choose "Reconnect extension".
Why: without the extension Claude cannot run the script in your tab; without space the run stops midway.

### 2. Download folder and "Ask where to save each file"
Open `chrome://settings/downloads` (Settings → Downloads).
- Location: any existing folder; the normal one is Downloads (`~/Downloads` on macOS). Claude reads the folder from Chrome's settings and gives it to the packer, which later moves the files into the case folder.
- Turn OFF "Ask where to save each file before downloading".

How to check: the switch is grey/off. Claude waits 10 to 15 s and re-runs its check (Chrome writes the change to its settings file with a delay; observed up to about 10 to 15 s).
Why: otherwise Chrome opens a Save dialog for every one of hundreds of files and the run stalls; the tool and the packer both expect the files in one known folder.

## After you send the link (Claude checks or asks these then)

### 3. The archive link and the network
Send Claude the archive site's address (copy it from Chrome's address bar). Claude opens it in a new tab of its own tab group.
If the site does not load: some Russian archive sites do not open through a VPN or open very slowly. Try without the VPN or add the site to the VPN's bypass list. Claude tells you this only when the site does not open.
If your VPN blocks the archive site and you use a bypass (a split-tunnel option of the VPN, or a local proxy that Chrome must be started with), start Chrome that way; a Chrome opened normally from the Dock may go through the VPN, and the page stays blank or a New Tab. After restarting Chrome, Claude opens the link again; the extension may need `/chrome`, "Reconnect extension".
If Chrome shows a certificate warning: Claude never clicks through a certificate warning; whether to continue is your decision.

### 4. Allow multiple automatic downloads
Claude checks this right after you send the link. To allow it in advance: open `chrome://settings/content/automaticDownloads` (Settings → Privacy and security → Site settings → Additional permissions → Automatic downloads), press "Add" next to "Allowed to automatically download multiple files" and enter the archive's site address.
Otherwise, on the first or second file Chrome may show "This site is trying to download multiple files". Press Allow.
If you pressed Block by mistake, downloads silently stop. To undo: click the icon at the right end of the address bar (or the lock icon at its left → Site settings), set Automatic downloads to Allow, then tell Claude to continue.

Why: without this permission Chrome refuses every download after the first.

### 5. Allow Claude to work on the archive site
- The first time Claude acts on the archive site, Claude Code asks for permission; the dialog starts with "Claude in Chrome wants to" and offers to allow all actions on that site for the session. Approve it. Claude mentions it when the prompt appears.
- JavaScript must be enabled in Chrome. It is on by default. To check: Settings → Privacy and security → Site settings → JavaScript → "Sites can use JavaScript".

How to check: Claude reports that it ran a test command on the page.
Why: the whole download is a script that runs inside the page.

### 6. Sign in yourself, open the file list, keep the tab
- Sign in in Claude's tab with your own account. Never give your password to Claude. If the session expires during the run, Claude stops and asks you to sign in again.
- In that tab, open the case's file list (the table of files with the file count under it), click the magnifier "show file" button in the first row so that the file viewer opens on the first file, and tell Claude "done". This first click is yours on purpose: on the live site a click by script on a freshly loaded list reloaded the whole page instead of opening the viewer. Later in the run, after each reload of the list, Claude reopens the viewer itself with a mouse click through the extension; only if that fails twice does it ask you to click the magnifier of a named file.
- In our runs Claude in Chrome worked only with the tabs of its own tab group (observed; the Claude Code documentation says the extension collects the tabs Claude opens into a tab group). If Claude says it cannot see your page, open the case in the tab Claude opened (sign in and navigate there yourself).
- During the run do not close the tab, do not navigate away, and do not open the same archive site in another tab: the server keeps one "current file" per session. Do not use the viewer yourself. You can use other sites and other applications.
- Keep Claude's tab group open: in Claude Code, `/clear` closes Claude's tab group, open pages included (unless other work that survives the clear is still running). Switching sessions with `/resume` or exiting Claude Code closes the group only if it holds nothing but empty new tabs, but the run then has no one watching it. Do not use these commands during a run.

### 7. Folder name, macOS folder access and old files of this case
Claude reads the case title and reference from the page and proposes a folder name and place (by default `~/Documents/Archive cases/<case>`), shown as a full path. Answer "yes" or give another folder.
Claude then checks the folders itself and says something only when needed:
- macOS folder access: Documents, Desktop and Downloads are protected by macOS. The packer runs from Claude Code, so macOS asks the access for the app that runs Claude Code (Terminal, iTerm, VS Code and so on), not for Chrome; Chrome needs access only to its own download folder, which it normally has. Claude lists the download folder and creates the case folder (`mkdir -p`, the write check) in the background; if that is refused, or has not finished within about 5 s because a macOS window is waiting, it asks you to press Allow, or to turn the folder on in System Settings, Privacy & Security, Files and Folders, under that app. (The exact wording of the macOS window is to be confirmed in a live run.)
- iCloud: Claude checks read-only whether "Desktop & Documents Folders" is synced with iCloud (two signals that must agree; if they do not, it asks you to look at System Settings, Apple Account, iCloud, iCloud Drive). Only if it is synced and the destination is in Documents or Desktop, or the destination is inside iCloud Drive or another cloud storage folder, Claude tells you that a large case folder will also be uploaded; choose a folder outside it if you do not want that.
If the download folder already has old files with names like `<case>_0000.jpg`, Claude tells you and asks before moving them aside: the packer picks the newest valid copy. When the packer puts a file into the case folder (or, when told to replace files, keeps the one there), it moves the other copies of that file from the download folder into a `_duplicates` folder inside the download folder (nothing is deleted), so that an old copy is never used later. A new download of a file that is already in the case folder in good order is left in the download folder until Claude packs again with the option to replace it.

### 8. Resolution, pilot, summary and your "yes"
Claude finds the scan's own (native) resolution and measures the first file at that resolution and one and two steps lower. It shows you a small table: pixel size, megabytes per file and for the whole case. Each step lower halves the width and the height, so a file is about four times smaller; nothing else changes in the file. The native resolution is the default and is recommended for reading handwriting and for evidence; a lower one saves disk space but small handwriting may become hard to read. Higher than native is not offered (it only enlarges the image), and an arbitrary size such as 3000 px is not possible without resizing afterwards, which loses quality. Answer "default" or name a level.
Then Claude downloads two files as a test (a case of one or two files is downloaded whole at this point), and shows one summary: number of files, the chosen resolution and image size, disk space needed, expected time (the server slows down later, so the real time can be several times the first estimate) and the cost forecast (the setup counted once plus the test files' cost per file for the whole case; API prices; on a Pro/Max subscription no money is charged, the subscription's usage limit is used). The full run starts only after your explicit "yes".

### 9. Keep the computer awake (asked right after your "yes")
The tested case took several hours: on a fresh page about 30 s to 1 minute per file (file switch about 10 to 30 s plus the server's render about 18 to 40 s), in slow periods up to about 6 minutes per file (switch up to about 190 s, render up to about 167 s). Connect the power adapter, keep the lid open, and disable sleep for the run.
- macOS: Claude first checks by itself, read-only, whether the computer is on power and set never to sleep (`pmset`). Only if it is on battery or may sleep does Claude ask, right after your "yes", whether it may run `caffeinate -i` (prevents idle sleep while the screen may still turn off) and stops it at the end; it does this only with your consent. `caffeinate -i` does not keep a laptop awake with the lid closed: closing the lid still puts it to sleep. By hand: System Settings → Battery (or Energy) → prevent automatic sleeping when the display is off; or run `caffeinate -i` in Terminal for the duration (stop it with Ctrl+C).
- Windows (untested): Settings → System → Power → set "Put my device to sleep" to Never while plugged in; `powercfg /query SCHEME_CURRENT SUB_SLEEP` shows the current setting.
The screen may turn off; the computer must not sleep, and the lid must stay open.

### 10. What you will see during the run
Normal: files appear in the download folder one by one; Claude reloads the page every 8 to 10 files (this is part of the speed cycle); Chrome's download icon shows activity; Claude sends a short progress note about every 25 files and a cost report about every 50.
Also normal: when the server fails three files in a row (an outage), the run pauses; Claude waits about 15 minutes and continues by itself, and tells you only if it keeps failing. If the file viewer is closed during the run, the run stops within seconds and Claude reopens it.
Not normal, and needs you: a captcha, a sign-in page, an access or limit message, the site sending pages instead of images (Claude reports a hard stop), a Save dialog, a "download multiple files" prompt, or Claude reporting that the extension connection dropped. Claude stops and tells you what to do.

### 11. After the run
Claude packs the files into the case folder with `manifest.json`, checks the count and the checksums, closes the tabs it opened (after telling you) and stops `caffeinate`. The final message gives the full path of the case folder, the number of files, the total size, the chosen resolution, any missing or damaged files and the cost. The scans carry the archive's watermark; do not redistribute them unless the archive's terms allow it.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| A Save dialog appears for each file | "Ask where to save each file" is on | Section 2; close the dialog, tell Claude to continue |
| Nothing downloads, no error | Automatic downloads were blocked | Section 4, "If you pressed Block" |
| Claude reports errors or repeated attempts on a file (the site answered with a short text error instead of the image) | Another file is open in the viewer, or the same site is open in another tab | Close the other tab, do not touch the viewer; Claude retries the file |
| Claude cannot see your page | The tab is not in Claude's tab group | Section 6 |
| Claude has no browser tools at all | Chrome integration is off (plan, `/login`, or not enabled) | Section 1: `claude --chrome` or `/chrome` |
| "Browser extension is not connected" or "No browsers are connected" | Chrome is not running (most common), the extension is not installed or not enabled, or it is signed in to a different claude.ai account or organization than Claude Code | Open Chrome (the way you normally start it for the archive site), check the extension and its account, then type `/chrome` in Claude Code and choose "Reconnect extension" |
| Browser actions stop working after a while ("Receiving end does not exist") | The extension's service worker went idle during a long session | Type `/chrome` in Claude Code and choose "Reconnect extension" |
| Claude reports a hard stop "non-image responses" | The site sent a page (sign-in, captcha, access message) instead of images | Look at the archive tab and tell Claude what it shows; Claude does not continue without your decision |
| Claude's tabs disappeared | `/clear` was typed, or the tabs were closed | Send the archive link again, sign in and open the viewer on the first file as at the start; Claude then opens the viewer at the last saved file it recorded (the run state lived in the closed tab) and continues; the packer reports any gap |
| Claude says the archive server keeps failing | A long server outage (three files in a row failed, several times) | Decide whether Claude should try again later or stop; nothing is lost |
| `python3` is not found | Python is not installed | Section 1 |
| Switching files becomes very slow | Server side | Claude reloads the file list page (normal); nothing to do |
| Claude asks you to click the magnifier of a named file | After a reload the viewer did not open, even after a second try | Click the magnifier in that file's row in the archive tab (go to the list page Claude names), then write "done" |
| The computer went to sleep | Sleep was not disabled | Wake it; Claude resumes from the last saved file recorded in the page session, and the packer reports any gap |
| Site does not open | VPN or network | Section 3 |
| The archive page stays blank or a New Tab although the VPN has a bypass for it | Chrome was opened normally (for example from the Dock) and goes through the VPN | Quit Chrome and start it the way your bypass requires (split-tunnel option or local proxy); section 3 |
