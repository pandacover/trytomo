"""Recompute the Windows benchmark from recorded predictions and synthetic labels."""
import argparse
import json
from pathlib import Path
import statistics
import sys

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
from intent import Decisions, parse
from score import TERMS, distribution, errors, words

NAMES = TERMS + ["Excel", "Chrome"]
CLIPS = {item["file"]: item for item in json.loads((HERE / "clips.json").read_text())}


def read_raw(root, step):
    with (root / f"step-{step}.jsonl").open(encoding="utf8") as stream:
        meta, silence, *rows = map(json.loads, stream)
    assert meta["step"] == step and silence["file"] == "silence"
    assert not silence["events"] and not any(silence["actions"].values())
    assert len(rows) == len(CLIPS) and [r["file"] for r in rows] == sorted(CLIPS)
    return dict(meta=meta, silence=silence, rows=rows)


def finals(row):
    return [e for e in row["events"] if e["final"]]


def validate(data):
    assert data[0]["meta"]["step"] == 0
    original = data[0]["rows"]
    for label in CLIPS.values():
        assert parse(label["text"], NAMES)[0] == label["target"]
    for run in data:
        rows = run["rows"]
        assert not run["silence"]["events"] and not any(run["silence"]["actions"].values())
        assert [r["file"] for r in rows] == sorted(CLIPS)
        for row, control in zip(rows, original):
            assert row["scheduled"] == control["scheduled"]
            assert [(e["frame"], e["segment"]) for e in finals(row)] == [
                (e["frame"], e["segment"]) for e in finals(control)]
            policy = Decisions(NAMES, run["meta"]["step"] > 0)
            for e in row["events"]:
                assert e["ms"] >= e["frame"]
                assert policy.update(e["text"], e["final"], lambda: e["ms"]) == (e["app"], e["linked"])
            # Check that every logged action came from the then-available hypothesis.
            assert set(row["actions"]) == set(policy.actions)
            for rule, actions in row["actions"].items():
                assert len(actions) == len(policy.actions[rule])
                for a, b in zip(actions, policy.actions[rule]):
                    assert a["app"] == b["app"] and a["final"] == b["final"]
                    assert 0 <= b["ms"]-a["ms"] <= 5


def score_run(run):
    rows, header, silent = run["rows"], run["meta"], run["silence"]
    wall = sum(r["wall"] for r in rows)
    cpu = sum(r["cpu"] for r in rows)
    labels = [CLIPS[r["file"]] for r in rows]
    refs = [words(c["text"]) for c in labels]
    hyps = [words(" ".join(e["text"] for e in finals(r))) for r in rows]
    edit_count = sum(errors(a,b) for a,b in zip(refs,hyps))
    returns = [(finals(r)[-1], c) for r,c in zip(rows,labels) if finals(r) and finals(r)[-1]["text"]]
    updates = [e for r in rows for e in r["events"] if not e["final"]]
    return dict(wall=round(wall,3), cpu_seconds=cpu, speech_pct=round(cpu*100/wall/header["logical"],3),
                silence_pct=round(silent["cpu"]*100/silent["wall"]/header["logical"],3),
                peak_MB=round(max(r["peak"] for r in rows)/1e6,1),
                startup_ms=header["startup_ms"], load_ms=header["load_ms"],
                exact=sum(a==b for a,b in zip(refs,hyps)), edits=edit_count,
                words=sum(map(len,refs)), WER=round(100*edit_count/sum(map(len,refs)),2),
                extra_decodes=len(updates), extra_cost_ms=distribution([e["cost"] for e in updates]) if updates else [],
                splits=sum(len(finals(r))>1 for r in rows), finals=len(returns),
                endpoint_ms=distribution([e["frame"]-c["end_ms"] for e,c in returns]),
                after_endpoint_ms=distribution([e["ms"]-e["frame"] for e,c in returns]),
                after_speech_ms=distribution([e["ms"]-c["end_ms"] for e,c in returns]),
                over_300=sum(e["ms"]-e["frame"] >= 300 for e,c in returns),
                worst_frame_ms=max(r["worst_ms"] for r in rows))


def classify(label, actions):
    """A clean hit requires the correct app with no second launch or premature guess."""
    target = label["target"]
    names = [a["app"] for a in actions]
    found = next((a for a in actions if a["app"] == target), None)
    delta = found["ms"]-label["target_ms"] if found else None
    clean = names == [target] and delta >= 0
    return dict(clean=clean, wrong=any(name != target for name in names),
                duplicate=len(set(names)) != len(names), missed=bool(target and not found),
                guessed=bool(found and delta < 0), partial=bool(actions and not actions[0]["final"]),
                delta=delta if clean else None, lead=label["end_ms"]-found["ms"] if clean else None)


def count_group(rows, rule, group):
    cases = [(CLIPS[r["file"]],r) for r in rows if CLIPS[r["file"]]["group"]==group]
    results = [classify(c,r["actions"][rule]) for c,r in cases]
    counts = {key:sum(item[key] for item in results)
              for key in ("clean","wrong","duplicate","missed","guessed","partial")}
    hit = [item for item in results if item["clean"]]
    early = [item for item in hit if item["lead"]>0]
    excal = [item for (c,r),item in zip(cases,results) if c["target"]=="Excalidraw"]
    return dict(n=len(results), **counts, early=len(early),
                early_delta_ms=distribution([x["delta"] for x in early]) if early else [],
                early150=sum(x["lead"]>150 for x in early), early300=sum(x["lead"]>300 for x in early),
                fast=sum(x["delta"]<300 for x in early),
                early_full_exact=sum(bool(item["lead"] and item["lead"]>0) and
                                     words(" ".join(e["text"] for e in finals(r)))==words(c["text"])
                                     for (c,r),item in zip(cases,results)),
                early_lead_ms=distribution([x["lead"] for x in early]) if early else [],
                boundary_ms=distribution([x["delta"] for x in hit]) if hit else [],
                excal_hits=sum(x["clean"] for x in excal),
                excal_early=sum(x["clean"] and x["lead"]>0 for x in excal))


def examples(rows, rule):
    """Time ordering for every dispatch, including launches the speaker retracts."""
    for row in rows:
        c = CLIPS[row["file"]]
        actions = row["actions"][rule]
        hit = classify(c, actions)
        print(c["voice"][3:5], c["file"][-6:-4], c["text"], c["target_ms"], c["end_ms"],
              [(a["app"], a["ms"], "final" if a["final"] else "partial") for a in actions],
              "unwanted" if hit["wrong"] else "")


def name_coverage(rows):
    """Separate availability of the spoken app name from dispatch rules."""
    compound = [(CLIPS[r["file"]], r["events"]) for r in rows if CLIPS[r["file"]]["group"] == "compound"]
    for app in (None, "Excalidraw"):
        cases = [(c, events) for c, events in compound if app is None or c["target"] == app]
        early = final = 0
        for c, events in cases:
            matches = [e for e in events if c["target"].lower() in words(e["text"])]
            early += any(e["ms"] < c["end_ms"] for e in matches)
            final += any(e["final"] for e in matches)
        print(" name present before end / in final / total", app or "all", early, final, len(cases))


def summarize(data, verbose=False):
    validate(data)
    first = data[0]["rows"]
    for run in data:
        step, rows = run["meta"]["step"], run["rows"]
        print(step, json.dumps(score_run(run)))
        name_coverage(rows)
        print("Changed finals",sum([e["text"] for e in finals(a)] != [e["text"] for e in finals(b)]
                                   for a,b in zip(first,rows)))
        for rule in rows[0]["actions"]:
            groups = {g: count_group(rows,rule,g) for g in ("compound","correction","cancel","negative")}
            print(rule, "compound", json.dumps(groups["compound"]))
            print(" corrections clean / wrong / missed", *[groups["correction"][k] for k in ("clean","wrong","missed")],
                  "cancel launches",groups["cancel"]["wrong"],"negative launches",groups["negative"]["wrong"])
            print(" unwanted / duplicate / premature across all clips",
                  *[sum(g[key] for g in groups.values()) for key in ("wrong","duplicate","guessed")])
            if verbose:
                examples(rows, rule)
            gains = []
            for base, row in zip(first, rows):
                c = CLIPS[row["file"]]
                if c["group"] != "compound":
                    continue
                a = classify(c,base["actions"]["final"])
                b = classify(c,row["actions"][rule])
                if a["clean"] and b["clean"]:
                    gains.append(a["delta"]-b["delta"])
            if gains:
                print(" paired count / median saved ms", len(gains), round(statistics.median(gains),1))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--raw", type=Path)
    p.add_argument("--steps", type=int, nargs="+", default=[0,400,800])
    p.add_argument("--save", type=Path)
    p.add_argument("--verbose", action="store_true")
    opts = p.parse_args()
    data = ([read_raw(opts.raw, step) for step in opts.steps] if opts.raw else
            json.loads((HERE / "results.json").read_text()))
    summarize(data, opts.verbose)
    if opts.save:
        opts.save.write_text(json.dumps(data, indent=2)+"\n", encoding="utf8")
