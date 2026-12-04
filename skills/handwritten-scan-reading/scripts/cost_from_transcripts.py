#!/usr/bin/env python3
"""Sum token usage and price per subagent (and per model) from Claude Code transcript JSONL files.

Transcripts live in  ~/.claude/projects/<project-dir>/<session-id>/subagents/agent-*.jsonl  (the main
session is ~/.claude/projects/<project-dir>/<session-id>.jsonl). Usage is deduplicated by message.id
(the same message is written several times, once per content block; the largest value of each counter
is kept). Prices come from prices.json (dated) and are looked up per ACTUAL model of each message;
a model without a price is reported with tokens only and a warning, never priced with a default. Haiku 5.5 uses a higher tier for a request whose total prompt tokens (input + cache writes + cache reads) exceed 100,000.
Cost is the API list price, not a share of a subscription limit.

Examples:
  python3 cost_from_transcripts.py ~/.claude/projects/<project-dir>/<session-id>/subagents
  python3 cost_from_transcripts.py agent-abc.jsonl agent-def.jsonl --json > cost.json
  python3 cost_from_transcripts.py <dir> --label-from-meta --csv
  python3 cost_from_transcripts.py <session>.jsonl <session>/subagents --since 2026-12-04T09:00:00Z --forecast 20 300
  (a path that does not exist, such as <session>/subagents when no subagent ran, is skipped with a warning)
  python3 cost_from_transcripts.py <dir> --price claude-fable-5-2=8,10,16,0.8,40
  python3 cost_from_transcripts.py <session>.jsonl --since <start> --setup-until <pilot start> --forecast 2 300
  (--setup-until: usage up to that time is one-time setup, counted once; only the usage after it is
   extrapolated per unit)
  python3 cost_from_transcripts.py <session>.jsonl --since <start> --forecast 2 300 --as-model claude-sonnet-5-5
  (--as-model prices ALL usage at that model's rates: an estimate of the same work on another model,
   assuming the same token counts, which another model would not reproduce exactly)
"""
import argparse
import csv
import glob
import io
import json
import os
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
FIELDS = ("input", "cache_write_5m", "cache_write_1h", "cache_read", "output")


def load_prices(path, overrides):
    with open(path, encoding="utf-8") as f:
        t = json.load(f)
    models = list(t["models"])
    for ov in overrides:
        try:
            name, vals = ov.split("=", 1)
            v = [float(x) for x in vals.split(",")]
            if len(v) != 5:
                raise ValueError
        except ValueError:
            sys.exit("error: --price expects model=input,cache_write_5m,cache_write_1h,cache_read,output  (got %r)" % ov)
        models.insert(0, dict(zip(("match",) + FIELDS, (name,) + tuple(v)), note="command-line override"))
    return t.get("date", "?"), models


def price_for(model, models):
    """Longest matching prefix wins; date suffixes such as -20261001 are ignored by prefix matching."""
    best = None
    for m in models:
        if model.startswith(m["match"]) and (best is None or len(m["match"]) > len(best["match"])):
            best = m
    return best


def parse_ts(text, what):
    """ISO 8601 -> aware datetime (naive input is taken as UTC)."""
    try:
        d = datetime.fromisoformat(text.strip().replace("Z", "+00:00"))
    except ValueError:
        sys.exit("error: %s expects an ISO 8601 time such as 2026-12-04T09:00:00Z (got %r)" % (what, text))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def line_ts(o):
    t = o.get("timestamp")
    if not isinstance(t, str):
        return None
    try:
        d = datetime.fromisoformat(t.replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def collect(files, since=None, until=None):
    msgs = {}  # id -> dict(model, counters, file)
    for fp in files:
        try:
            fh = open(fp, encoding="utf-8")
        except OSError as e:
            sys.stderr.write("warning: cannot read %s: %s\n" % (fp, e))
            continue
        with fh:
            for line in fh:
                if '"usage"' not in line:
                    continue
                try:
                    o = json.loads(line)
                except ValueError:
                    continue
                m = o.get("message")
                if not isinstance(m, dict) or not isinstance(m.get("usage"), dict) or not m.get("id"):
                    continue
                if m.get("model") in (None, "<synthetic>"):
                    continue
                ts = line_ts(o)
                if since or until:
                    if ts is None or (since and ts < since) or (until and ts > until):
                        continue
                u = m["usage"]
                cc = u.get("cache_creation") or {}
                w5 = cc.get("ephemeral_5m_input_tokens")
                w1 = cc.get("ephemeral_1h_input_tokens")
                total_w = u.get("cache_creation_input_tokens") or 0
                if w5 is None and w1 is None:
                    w5, w1 = total_w, 0
                c = {"input": u.get("input_tokens") or 0, "cache_write_5m": w5 or 0, "cache_write_1h": w1 or 0,
                     "cache_read": u.get("cache_read_input_tokens") or 0, "output": u.get("output_tokens") or 0}
                cur = msgs.setdefault(m["id"], {"model": m["model"], "file": fp, "c": {k: 0 for k in FIELDS}, "ts": ts})
                if ts is not None and (cur["ts"] is None or ts < cur["ts"]):
                    cur["ts"] = ts
                for k in FIELDS:
                    cur["c"][k] = max(cur["c"][k], c[k])
    return msgs


def message_cost(c, p):
    """Price of one message's counters under price entry p (the Haiku tier depends on that request's prompt)."""
    q = p
    thr = p.get("prompt_threshold")
    if thr and p.get("above") and (c["input"] + c["cache_write_5m"] + c["cache_write_1h"] + c["cache_read"]) > thr:
        q = p["above"]
    return sum(c[k] * q[k] for k in FIELDS) / 1e6


def role_of(fp):
    """'main session' for <session>.jsonl, 'subagent' for files under .../subagents/ or named agent-*."""
    parts = os.path.normpath(fp).split(os.sep)
    if "subagents" in parts[:-1] or os.path.basename(fp).startswith("agent-"):
        return "subagent"
    return "main session"


def expand(paths):
    """Transcript files from files and directories. A missing path (for example <session>/subagents when no
    subagent ran) is skipped with a warning; exit 2 only when no transcript file is left."""
    files = []
    for p in paths:
        p = os.path.expanduser(p)
        if os.path.isdir(p):
            files += sorted(glob.glob(os.path.join(p, "**", "*.jsonl"), recursive=True))
        elif os.path.isfile(p):
            files.append(p)
        else:
            sys.stderr.write("warning: not found, skipped: %s\n" % p)
    if not files:
        sys.stderr.write("error: no .jsonl transcripts found\n")
        sys.exit(2)
    return files


def label_of(fp, use_meta):
    base = os.path.basename(fp)[:-6]
    meta = fp[:-6] + ".meta.json"
    if use_meta and os.path.exists(meta):
        try:
            with open(meta, encoding="utf-8") as f:
                m = json.load(f)
            return "%s | %s" % (base, m.get("description") or m.get("agentType") or "")
        except ValueError:
            pass
    return base


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="+", help="transcript .jsonl files or directories (searched recursively)")
    ap.add_argument("--prices", default=os.path.join(HERE, "prices.json"), help="price table JSON (default: prices.json next to this script)")
    ap.add_argument("--price", action="append", default=[], metavar="MODEL=in,cw5m,cw1h,cr,out", help="override or add a price (USD per 1M tokens)")
    ap.add_argument("--label-from-meta", action="store_true", help="append the description from agent-*.meta.json to each label")
    ap.add_argument("--since", metavar="ISO8601", help="count only messages at or after this time (transcript line timestamp)")
    ap.add_argument("--until", metavar="ISO8601", help="count only messages at or before this time")
    ap.add_argument("--forecast", nargs=2, type=int, metavar=("DONE", "TOTAL"),
                    help="linear forecast for the whole job: DONE units finished so far out of TOTAL")
    ap.add_argument("--setup-until", metavar="ISO8601",
                    help="with --forecast: usage up to this time (for example the pilot's start) is one-time setup, "
                         "counted once; only the usage after it is extrapolated per unit")
    ap.add_argument("--as-model", metavar="MODEL",
                    help="estimate: price all usage at this model's rates (from the price table or --price), "
                         "as if the same tokens had been spent on that model")
    ap.add_argument("--json", action="store_true", help="print JSON")
    ap.add_argument("--csv", action="store_true", help="print CSV")
    a = ap.parse_args()
    if a.forecast:
        if a.forecast[0] <= 0:
            sys.stderr.write("error: --forecast DONE must be greater than 0 (got %d): nothing finished yet, no per-unit cost to extrapolate\n" % a.forecast[0])
            sys.exit(2)
        if a.forecast[1] < a.forecast[0]:
            sys.stderr.write("error: --forecast TOTAL (%d) must be at least DONE (%d)\n" % (a.forecast[1], a.forecast[0]))
            sys.exit(2)
    since = parse_ts(a.since, "--since") if a.since else None
    until = parse_ts(a.until, "--until") if a.until else None
    setup_until = parse_ts(a.setup_until, "--setup-until") if a.setup_until else None
    if setup_until and not a.forecast:
        sys.stderr.write("error: --setup-until needs --forecast DONE TOTAL\n")
        sys.exit(2)
    if setup_until and ((since and setup_until < since) or (until and setup_until > until)):
        sys.stderr.write("error: --setup-until must lie inside the --since / --until window\n")
        sys.exit(2)
    date, models = load_prices(a.prices, a.price)
    as_price = None
    if a.as_model:
        as_price = price_for(a.as_model, models)
        if as_price is None or any(as_price.get(k) is None for k in FIELDS):
            sys.stderr.write("error: --as-model %r has no price in %s (date %s); add one with --price\n"
                             % (a.as_model, os.path.basename(a.prices), date))
            sys.exit(2)
    files = expand(a.paths)
    msgs = collect(files, since, until)
    if not msgs:
        sys.exit("error: no usage records found in %d file(s)%s" % (len(files), " in the given time window" if (since or until) else ""))
    rows, warn = {}, {}
    for mid, v in msgs.items():
        key = (v["file"], v["model"])
        r = rows.setdefault(key, {"label": label_of(v["file"], a.label_from_meta), "model": v["model"], "role": role_of(v["file"]), "messages": 0,
                                  **{k: 0 for k in FIELDS}, "cost_usd": 0.0, "priced": True})
        r["messages"] += 1
        for k in FIELDS:
            r[k] += v["c"][k]
    # price every message on its own: the Haiku tier depends on the prompt size of EACH request
    for (fp, model), r in rows.items():
        p = as_price or price_for(model, models)
        if p is None or any(p.get(k) is None for k in FIELDS):
            r["priced"], r["cost_usd"] = False, None
            warn[model] = "no price for model %r in %s (date %s): tokens only. Use --price or edit the table." % (model, os.path.basename(a.prices), date)
            continue
        total = 0.0
        for v in msgs.values():
            if v["file"] != fp or v["model"] != model:
                continue
            total += message_cost(v["c"], p)
        r["cost_usd"] = round(total, 4)
        if p.get("note") and "assumed" in p["note"]:
            warn.setdefault("~" + p["match"], "note for %s: %s" % (p["match"], p["note"]))
    out = sorted(rows.values(), key=lambda r: (r["label"], r["model"]))
    priced = [r["cost_usd"] for r in out if r["priced"]]
    def agg(keyf):
        g = {}
        for r in out:
            e = g.setdefault(keyf(r), {**{k: 0 for k in FIELDS}, "messages": 0, "cost_usd": 0.0, "unpriced_rows": 0})
            for k in FIELDS:
                e[k] += r[k]
            e["messages"] += r["messages"]
            if r["priced"]:
                e["cost_usd"] = round(e["cost_usd"] + r["cost_usd"], 4)
            else:
                e["unpriced_rows"] += 1
        return g
    by_model = agg(lambda r: r["model"])
    by_agent = agg(lambda r: r["label"])
    by_role = agg(lambda r: r["role"])
    grand = {**{k: sum(r[k] for r in out) for k in FIELDS}, "messages": len(msgs),
             "cost_usd": round(sum(priced), 4), "unpriced_rows": sum(1 for r in out if not r["priced"])}
    grand["all_tokens"] = sum(grand[k] for k in FIELDS)
    caveat = ("Cost at API list prices (table dated %s); on a Pro/Max subscription no money is charged, "
              "the subscription's usage limit is used." % date)
    if a.as_model:
        caveat = ("ESTIMATE: all usage priced at %s rates (the actual tokens, as if spent on that model; another "
                  "model would not use exactly the same tokens). " % a.as_model) + caveat
    forecast = None
    if a.forecast:
        done, total = a.forecast
        setup_usd, setup_tokens = 0.0, 0
        if setup_until:
            for v in msgs.values():
                if v["ts"] is None or v["ts"] > setup_until:
                    continue
                setup_tokens += sum(v["c"][k] for k in FIELDS)
                p = as_price or price_for(v["model"], models)
                if p is not None and all(p.get(k) is not None for k in FIELDS):
                    setup_usd += message_cost(v["c"], p)
        sample_usd = grand["cost_usd"] - setup_usd
        sample_tokens = grand["all_tokens"] - setup_tokens
        forecast = {"done": done, "total": total, "per_unit_usd": round(sample_usd / done, 4),
                    "forecast_total_usd": round(setup_usd + sample_usd / done * total, 4),
                    "remaining_usd": round(sample_usd / done * (total - done), 4),
                    "per_unit_tokens": round(sample_tokens / done),
                    "forecast_total_tokens": round(setup_tokens + sample_tokens / done * total),
                    "remaining_tokens": round(sample_tokens / done * (total - done)),
                    "excludes_unpriced_rows": grand["unpriced_rows"] > 0}
        if setup_until:
            forecast.update({"setup_until": a.setup_until, "setup_usd": round(setup_usd, 4), "setup_tokens": setup_tokens})
    summary = {"price_table_date": date, "api_prices_caveat": caveat, "as_model": a.as_model, "estimate": bool(a.as_model),
               "window": {"since": a.since, "until": a.until},
               "by_model": by_model, "by_agent": by_agent, "by_role": by_role, "grand_total": grand, "forecast": forecast,
               "files": len(files), "unique_messages": len(msgs), "rows": out,
               "total_usd_priced_rows": round(sum(priced), 4), "unpriced_rows": sum(1 for r in out if not r["priced"]),
               "warnings": sorted(warn.values())}
    if a.json:
        print(json.dumps(summary, indent=1))
    elif a.csv:
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["label", "model", "messages", *FIELDS, "cost_usd", "role"])
        for r in out:
            w.writerow([r["label"], r["model"], r["messages"], *[r[k] for k in FIELDS], "" if r["cost_usd"] is None else r["cost_usd"], r["role"]])
        w.writerow(["TOTAL", "", grand["messages"], *[grand[k] for k in FIELDS], grand["cost_usd"], ""])
        for name, g in (("model", by_model), ("role", by_role), ("agent", by_agent)):
            for key, e in g.items():
                w.writerow(["SUBTOTAL " + name + ": " + key, "", e["messages"], *[e[k] for k in FIELDS], e["cost_usd"], ""])
        if forecast:
            w.writerow(["FORECAST done/total", "", "", forecast["done"], forecast["total"], "", "", "", "", ""])
            w.writerow(["FORECAST per_unit_usd,forecast_total_usd,remaining_usd", "", "", forecast["per_unit_usd"],
                        forecast["forecast_total_usd"], forecast["remaining_usd"], "", "", "", ""])
            w.writerow(["FORECAST per_unit_tokens,forecast_total_tokens,remaining_tokens", "", "", forecast["per_unit_tokens"],
                        forecast["forecast_total_tokens"], forecast["remaining_tokens"], "", "", "", ""])
            if "setup_usd" in forecast:
                w.writerow(["FORECAST setup_until,setup_usd,setup_tokens", "", "", forecast["setup_until"],
                            forecast["setup_usd"], forecast["setup_tokens"], "", "", "", ""])
        w.writerow(["NOTE", caveat])
        print(buf.getvalue(), end="")
    else:
        if a.as_model:
            print("ESTIMATE: money priced at %s rates for all rows\n" % a.as_model)
        print("%-44s %-20s %5s %9s %10s %9s %11s %9s %9s" % ("label", "model", "msgs", "input", "cw 5m", "cw 1h", "cache read", "output", "USD"))
        for r in out:
            print("%-44s %-20s %5d %9d %10d %9d %11d %9d %9s" % (
                r["label"][:44], r["model"][:20], r["messages"], r["input"], r["cache_write_5m"], r["cache_write_1h"],
                r["cache_read"], r["output"], "n/a" if r["cost_usd"] is None else "%.2f" % r["cost_usd"]))
        print("total (priced rows): %.2f USD; unique messages: %d; price table date %s" % (summary["total_usd_priced_rows"], len(msgs), date))
        hdr = "%-44s %5s %9s %10s %9s %11s %9s %9s"
        def line(name, e):
            print(hdr % (name[:44], e["messages"], e["input"], e["cache_write_5m"], e["cache_write_1h"], e["cache_read"], e["output"],
                         "%.2f" % e["cost_usd"] + ("+" if e["unpriced_rows"] else "")))
        for title, g in (("by model", by_model), ("by agent role", by_role), ("by agent", by_agent)):
            print("\n" + hdr % (title, "msgs", "input", "cw 5m", "cw 1h", "cache read", "output", "USD"))
            for key, e in g.items():
                line(key, e)
        print()
        line("GRAND TOTAL", grand)
        print("all tokens: %d" % grand["all_tokens"])
        if forecast:
            print("\nForecast (linear, %d of %d done): per unit %.4f USD / %d tokens; whole job %.2f USD / %d tokens; remaining %.2f USD / %d tokens%s" % (
                forecast["done"], forecast["total"], forecast["per_unit_usd"], forecast["per_unit_tokens"], forecast["forecast_total_usd"],
                forecast["forecast_total_tokens"], forecast["remaining_usd"], forecast["remaining_tokens"],
                " (unpriced rows excluded from money)" if forecast["excludes_unpriced_rows"] else ""))
            if "setup_usd" in forecast:
                print("One-time setup up to %s: %.2f USD / %d tokens, counted once in the whole job; only the usage after it is extrapolated" % (
                    forecast["setup_until"], forecast["setup_usd"], forecast["setup_tokens"]))
        print("\n" + caveat)
    for w in summary["warnings"]:
        sys.stderr.write("WARNING: %s\n" % w)
    if summary["unpriced_rows"]:
        sys.stderr.write("WARNING: %d row(s) have no price; the total excludes them.\n" % summary["unpriced_rows"])


if __name__ == "__main__":
    main()
