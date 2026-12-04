# Cost report for an ELAR run

This file defines what Claude reports to the owner about the cost of an ELAR download run, and how it measures it.

## Where the cost comes from

- The in-page downloader (the JavaScript that runs inside the ELAR page) spends **no tokens**. It runs in the browser.
- Tokens are spent on Claude's own calls: polling the downloader's progress, reload cycles, the level probe and the pilot checks.
- Therefore **polling less often is the main saving**. Poll at a long interval, do not re-read large status blobs, and do not repeat the probe once the level is known.

## When to show the report

1. **Forecast after the pilot**: once the pilot (a few files) is done, show the cost so far and the linear forecast for the whole job.
2. **Interim total about every 50 files** during a long run (same table, with the forecast refreshed).
3. **Final report** when the run ends.

## How Claude measures it

The whole run happens in the main session, so Claude reads the main session's transcript: `~/.claude/projects/<project dir>/<session id>.jsonl` (in the skill, `<session id>` is `${CLAUDE_SESSION_ID}`). If a subagent ran, its transcripts are in `~/.claude/projects/<project dir>/<session id>/subagents/`; passing that folder is harmless when it does not exist (the script skips a missing path with a warning).

Command (`<COST>` as defined in SKILL.md; note the run start time and use it for `--since`):

```
python3 -I <COST> <session>.jsonl <session>/subagents --since <run start, ISO 8601, e.g. 2026-12-04T09:00:00Z> --forecast <done> <total>
```

`--until` closes the window (for a final report of a finished run). For the closer figure after a few reload cycles, use the full run's start time noted in Step 7: `--since <full-run start> --forecast <files done since then> <N - 2>` (the two pilot files are not part of the full run), plus the cost before it (`--since <run start> --until <full-run start>`). For another model, add `--as-model <model id>`: all usage is priced at that model's rates and the output is labelled ESTIMATE (it assumes the same token counts, which another model would not reproduce exactly). `--json` and `--csv` give machine-readable output; the text, CSV and JSON outputs all carry totals per model, per role (main session or subagent) and per agent (transcript file). Messages are deduplicated by message id; each message is priced by its own model, which for this run is the model the session ran on.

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

By model:             Sonnet 5.5: 6,880,000 tokens, 4.20 USD
By agent:             main session: 6,880,000 tokens, 4.20 USD

Money at API prices: 4.20 USD; per file 0.21 USD
Forecast for all 300 files: 63 USD (about 59 USD remaining), about 103 million tokens

This is the cost at API prices; on a Pro/Max subscription no money is charged, the subscription's usage limit is used.
```

(The numbers above are illustrative, not measurements.)

## Limits of the estimate

- It is based on transcripts, so it counts only what the transcripts record; work outside them is not counted.
- The price table (`skills/handwritten-scan-reading/scripts/prices.json`) carries a date and can be out of date. The script prints that date with every result.
- A model missing from the table is reported with tokens only and a warning, with no price; the money total then excludes it (the forecast notes this). Pass `--price MODEL=in,cw5m,cw1h,cr,out` to add a price.
- The forecast is linear (cost per finished file times total files); the pilot is a small sample and includes the one-time setup, so refresh it as the run proceeds with the full run's start time.
- A figure for a model other than the one that ran is only an estimate (`--as-model`).
- Money is the API list price. On a Pro/Max subscription nothing is charged; the usage limit of the subscription is consumed instead.
