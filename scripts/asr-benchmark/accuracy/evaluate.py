"""Validate the native traces, then compare action simulations under identical assumptions."""
import argparse
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "incremental"
sys.path[:0] = [str(HERE), str(BASE), str(HERE.parent)]
from intent import Decisions, parse
from phonetic import resolve
from policy import ARMS, simulate
from score import TERMS, words, errors, distribution

NAMES = TERMS + ["Excel", "Chrome"]


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


CUES = read(HERE / "cues.json")
CLIPS = {r["file"]: dict(r, **CUES.get(r["file"], {}), dataset=tag)
         for tag, directory in [("prior", BASE), ("new", HERE)]
         for r in read(directory / "clips.json")}


def load_raw(root, arm):
    with (root / (arm+".jsonl")).open(encoding="utf8") as stream:
        meta, silence, *rows = map(json.loads, stream)
    return dict(meta=meta, silence=silence, rows=rows)


def validate(data):
    control = data["static"]["rows"]
    assert len(CLIPS) == 80
    prior = read(BASE / "results.json")[1]
    assert prior["meta"]["step"] == 400
    for old,new in zip(prior["rows"],control):
        assert old["file"] == new["file"]
        assert [(e["frame"],e["text"],e.get("segment")) for e in old["events"]] == [
            (e["frame"],e["text"],e.get("segment")) for e in new["events"]]
    for c in CLIPS.values():
        assert parse(c["text"], NAMES)[0] == c["target"]
    for decoder, record in data.items():
        assert record["meta"]["arm"] == decoder
        assert record["silence"]["file"] == "silence" and not record["silence"]["events"]
        assert [r["file"] for r in record["rows"]] == sorted(CLIPS, key=lambda f: (CLIPS[f]["dataset"]=="new", f))
        for row, base in zip(record["rows"], control, strict=True):
            assert row["scheduled"] == base["scheduled"]
            assert [(e["frame"], e.get("segment")) for e in row["events"]] == [
                (e["frame"], e.get("segment")) for e in base["events"]]
            assert sum(e["final"] for e in row["events"]) == 1 and row["events"][-1]["final"]
            linked = Decisions(NAMES, True)
            for e in row["events"]:
                assert e["frame"] <= e["raw_ms"] <= e["resolved_ms"] <= e["ms"]
                assert (e["app"], e["linked"]) == parse(e["text"], NAMES)
                assert (e["resolved"], e["score"], e["margin"]) == resolve(e["text"], NAMES)
                assert list(parse(e["resolved"], NAMES)) == e["parsed"]
                linked.update(e["text"], e["final"], lambda: e["raw_ms"])
            baseline,_ = simulate(row["events"],NAMES,False,False)
            assert [(x["app"],x["commit"]) for x in baseline] == [
                (a["app"],a["ms"]) for a in linked.actions["linked"]]


def stats(values):
    return distribution(values) if values else []


def cost(run):
    meta, silence, rows = (run[k] for k in ("meta", "silence", "rows"))
    wall = sum(r["wall"] for r in rows)
    updates = [e for r in rows for e in r["events"]]
    finals = [e for e in updates if e["final"]]
    return dict(cpu_pct=round(sum(r["cpu"] for r in rows)*100/wall/meta["logical"],3),
                silence_pct=round(silence["cpu"]*100/silence["wall"]/meta["logical"],3),
                wall=round(wall,1), peak_MB=round(max(r["peak"] for r in rows)/1e6,1),
                startup=round(meta["startup_ms"]), load=round(meta["load_ms"]),
                extra_decodes=len(updates)-len(finals),
                raw_added=stats([e["raw_ms"]-e["frame"] for e in finals]),
                resolved_added=stats([e["resolved_ms"]-e["frame"] for e in finals]),
                end_to_final=stats([e["resolved_ms"]-CLIPS[r["file"]]["end_ms"]
                                    for e,r in zip(finals,rows,strict=True)]),
                matcher=stats([e["resolved_ms"]-e["raw_ms"] for e in updates]))


def score_clip(row, sound, speculate, delay, wait_final=False):
    label = CLIPS[row["file"]]
    events = row["events"]
    attempts, signals = simulate(events, NAMES, sound, speculate, delay, wait_final=wait_final)
    target = label["target"]
    ref = words(label["text"])
    hyp = words(events[-1]["resolved" if sound else "text"])
    shown = [x for x in attempts if x["visible"] is not None]
    retained = [x["app"] for x in shown if x["withdraw"] is None]
    wrong = [x for x in shown if x["app"] != target]
    correct = [x for x in shown if x["app"] == target]
    clean = bool(target and len(shown) == 1 and retained == [target]
                 and correct[0]["commit"] >= label["target_ms"])
    end = label["end_ms"]
    early = clean and correct[0]["visible"] < end
    cue = label.get("cue_end_ms")
    kind = "revise" if label["group"] == "correction" else "abort"
    heard = next((s["ms"] for s in signals if cue and s["kind"] == kind and
                  s["ms"] >= label["cue_start_ms"]), None)
    undos = [x["withdraw"] for x in wrong if x["withdraw"] is not None]
    return dict(file=row["file"], group=label["group"], dataset=label["dataset"],
                target=target, attempts=attempts, signals=signals, retained=retained,
                exact=ref==hyp, edits=errors(ref,hyp), nwords=len(ref),
                name=bool(target and target.lower() in hyp),
                false_excal="excalidraw" in hyp and "excalidraw" not in ref,
                changed=events[-1]["text"] != events[-1]["resolved"] if sound else False,
                prepared=len(attempts), abandoned=sum(1 for x in attempts if x["visible"] is None),
                wrong_prep=any(x["app"] != target for x in attempts),
                off_target_prep=any(x["app"] not in (label["first"],target) for x in attempts),
                clean=clean, early=early, decision=clean and correct[0]["commit"]<end,
                decision_ms=correct[0]["commit"]-label["target_ms"] if clean else None,
                effect_ms=correct[0]["visible"]-label["target_ms"] if clean else None,
                lead=end-correct[0]["visible"] if early else None,
                missed=bool(target and not correct), wrong=bool(wrong),
                mismatched=any(x["app"] not in (label["first"],target) for x in shown),
                duplicates=len({x["app"] for x in shown}) != len(shown),
                wrong_left=any(a != target for a in retained), undo=bool(undos),
                reached=bool(target and retained == [target]),
                late=bool(cue and any(x["visible"] >= cue for x in wrong)),
                hidden_cancel=any(x["app"] != target and x["visible"] is None for x in attempts),
                heard_ms=heard-cue if heard is not None else None,
                undo_ms=min(undos)-cue if cue and undos else None,
                dwell_ms=sum(x["withdraw"]-x["visible"] for x in wrong if x["withdraw"] is not None))


def summarize(cases):
    direct = [r for r in cases if r["group"]=="compound"]
    excal = [r for r in direct if r["target"]=="Excalidraw"]
    risk = [r for r in cases if r["group"]!="compound"]
    def count(rows, k):
        return sum(r[k] for r in rows)
    def times(rows, k):
        return stats([r[k] for r in rows if r[k] is not None])
    def group(g, k):
        return sum(r[k] for r in risk if r["group"]==g)
    return dict(n=len(cases), exact=count(cases,"exact"), edits=count(cases,"edits"), words=count(cases,"nwords"),
                WER=round(count(cases,"edits")*100/count(cases,"nwords"),2),
                substitutions=count(cases,"changed"), direct=len(direct), names=count(direct,"name"),
                excal=len(excal), excal_name=count(excal,"name"), false_excal=count(cases,"false_excal"),
                excal_clean=count(excal,"clean"), excal_early=count(excal,"early"),
                clean=count(direct,"clean"), early=count(direct,"early"),
                early_exact=sum(r["early"] and r["exact"] for r in direct),
                decision=count(direct,"decision"), missed=count(direct,"missed"),
                fast=sum(r["early"] and r["decision_ms"]<300 for r in direct),
                wrong_direct=count(direct,"wrong"), decision_ms=times(direct,"decision_ms"),
                effect_ms=times(direct,"effect_ms"), lead_ms=times(direct,"lead"),
                risk=len(risk), wrong=count(risk,"wrong"), left=count(risk,"wrong_left"),
                corrected=group("correction","reached"), clean_correction=group("correction","clean"),
                revision_wrong=group("correction","wrong"), cancel_wrong=group("cancel","wrong"),
                negative=group("negative","wrong"), mismatched=count(cases,"mismatched"),
                duplicates=count(cases,"duplicates"), late=count(risk,"late"),
                hidden_cancel=count(risk,"hidden_cancel"), undo=count(risk,"undo"),
                undo_ms=times(risk,"undo_ms"), dwell_ms=times([r for r in risk if r["undo"]],"dwell_ms"),
                cues=sum(r["heard_ms"] is not None for r in risk), cue_ms=times(risk,"heard_ms"),
                cancel_cues=sum(r["group"]=="cancel" and r["heard_ms"] is not None for r in risk),
                prepared=count(cases,"prepared"),abandoned=count(cases,"abandoned"),
                direct_bad_prep=count(direct,"wrong_prep"),risk_bad_prep=count(risk,"wrong_prep"),
                off_target_prep=count(cases,"off_target_prep"),
                false_cues=sum(bool(r["signals"]) for r in direct))


def compare(data, delay=300, dataset="both", wait_final=False):
    for arm, (decoder, sound, speculate) in ARMS.items():
        if decoder not in data or (wait_final and not speculate):
            continue
        cases = [score_clip(r, sound, speculate, delay, wait_final) for r in data[decoder]["rows"]
                 if dataset in ("both", CLIPS[r["file"]]["dataset"])]
        yield arm, summarize(cases), cases


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--raw", type=Path)
    p.add_argument("--save", type=Path)
    p.add_argument("--dataset", choices=["prior","new","both"], default="both")
    p.add_argument("--delay", type=int, default=300)
    p.add_argument("--verbose", action="store_true")
    p.add_argument("--wait-final", action="store_true", help="Explore preparing early and revealing only on a final")
    args = p.parse_args()
    data = ({a:load_raw(args.raw,a) for a in ("static","context")} if args.raw
            else read(HERE / "results.json"))
    validate(data)
    for arm, record in data.items():
        print(arm, json.dumps(cost(record)))
    for arm, result, cases in compare(data,args.delay,args.dataset,args.wait_final):
        print(arm,json.dumps(result))
        if args.verbose:
            for case in cases:
                print(json.dumps(case))
    if args.save:
        args.save.write_text(json.dumps(data,separators=(",",":"))+"\n",encoding="utf8")
