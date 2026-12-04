# Cost report for an ELAR run

This file defines what Claude reports to the owner about the cost of an ELAR download run, and how it measures it.

## Where the cost comes from

- The in-page downloader (the JavaScript that runs inside the ELAR page) spends **no tokens**. It runs in the browser.
- Tokens are spent on Claude's own calls: polling the downloader's progress, reload cycles, the level probe and the pilot checks.
- Therefore **polling less often is the main saving**. Poll at a long interval, do not re-read large status blobs, and do not repeat the probe once the level is known.

## When to show the report

1. **Forecast after the pilot**: once the pilot (P = min(2, N) files) is done, show one forecast for the whole job: the setup before the pilot counted once, plus the pilot's cost per file times the number of files (`--setup-until`, below).
2. **Interim total about every 50 files** during a long run (same table, with the forecast refreshed: everything before the full run counted once, `--setup-until <full-run start>`, below).
3. **Final report** when the run ends.

## How Claude measures it

The whole run happens in the main session, so Claude reads the main session's transcript: `~/.claude/projects/<project dir>/<session id>.jsonl` (in the skill, `<session id>` is `${CLAUDE_SESSION_ID}`). If a subagent ran, its transcripts are in `~/.claude/projects/<project dir>/<session id>/subagents/`; passing that folder is harmless when it does not exist (the script skips a missing path with a warning).

Command (`<COST>` as defined in SKILL.md; `<run start>` is the start time noted in Step 0, `<pilot start>` the one noted in Step 5, `<full-run start>` the one noted in Step 7; P is the number of pilot files, N the number of files; `<done>` is `status().done`, which includes the pilot):

```
# after the pilot (Step 6): setup counted once, the pilot's P files extrapolated
python3 -I <COST> <session>.jsonl <session>/subagents --since <run start, ISO 8601, e.g. 2026-12-04T09:00:00Z> \
    --setup-until <pilot start> --forecast <P> <N>
# interim reports (about every 50 files): setup and pilot counted once, the full run's files extrapolated
python3 -I <COST> <session>.jsonl <session>/subagents --since <run start> \
    --setup-until <full-run start> --forecast <done - P> <N - P>
# final report of a finished run: no forecast
python3 -I <COST> <session>.jsonl <session>/subagents --since <run start>
```

Without `--setup-until`, `--forecast` is linear over everything since `--since`: after a two-file pilot it would multiply the one-time setup dialogue, level probe and measurements by the number of files. With it, the forecast is cost(`--since <run start> --until <setup-until time>`) + (cost after that time / DONE) × TOTAL, and the output shows the setup part separately. These are the same commands as in SKILL.md, "Cost reports".

`--until` closes the window (for a final report of a finished run). For another model, add `--as-model <model id>`: all usage is priced at that model's rates and the output is labelled ESTIMATE (it assumes the same token counts, which another model would not reproduce exactly). `--json` and `--csv` give machine-readable output; the text, CSV and JSON outputs all carry totals per model, per role (main session or subagent) and per agent (transcript file). Messages are deduplicated by message id; each message is priced by its own model, which for this run is the model the session ran on.

## Report format

The report must contain:

- tokens by kind: input, output, cache write 5m, cache write 1h, cache read, and the grand total;
- the same per model and per agent (normally one line: the main session; subagent lines appear only if a subagent ran);
- money at API list prices, total and per file;
- the forecast (per file, whole job, remaining), for the pilot and interim reports;
- the caveat line, in the owner's language.

### Example shown to the owner

```
Cost of this run (since 09:00), 20 of 300 files downloaded

Tokens by kind:
  input                  52,000
  output                118,000
  cache write 5 min     310,000
  cache write 1 h             0
  cache read          6,400,000
  total               6,880,000

By model:             Sonnet 5.5: 6,880,000 tokens, 2.70 USD
By agent:             main session: 6,880,000 tokens, 2.70 USD

Money at API prices: 2.70 USD; per file 0.135 USD
Forecast for all 300 files: 40.49 USD (about 37.79 USD remaining), about 103 million tokens

This is the cost at API prices; on a Pro/Max subscription no money is charged, the subscription's usage limit is used.
```

(The token numbers above are illustrative, not measurements. The money follows from them at the Sonnet 5.5 prices in `prices.json` dated 2026-12-02, USD per million tokens: input 52,000 × 2.00 = 0.104, output 118,000 × 10.00 = 1.18, cache write 5 min 310,000 × 2.50 = 0.775, cache read 6,400,000 × 0.10 = 0.64; total 2.699, about 2.70 USD. For simplicity the forecast line above is the plain linear one over the run so far; a real interim report uses the interim command above, which counts the setup and the pilot once and shows them on a separate line.)

## Limits of the estimate

- It is based on transcripts, so it counts only what the transcripts record; work outside them is not counted.
- The price table (`skills/handwritten-scan-reading/scripts/prices.json`) carries a date and can be out of date. The script prints that date with every result.
- A model missing from the table is reported with tokens only and a warning, with no price; the money total then excludes it (the forecast notes this). Pass `--price MODEL=in,cw5m,cw1h,cr,out` to add a price.
- The forecast is linear (cost per finished file times total files); after the pilot use `--setup-until <pilot start>` so that the one-time setup is counted once; the pilot is a small sample, so refresh the forecast as the run proceeds with `--setup-until <full-run start>`.
- A figure for a model other than the one that ran is only an estimate (`--as-model`).
- Money is the API list price. On a Pro/Max subscription nothing is charged; the usage limit of the subscription is consumed instead.
