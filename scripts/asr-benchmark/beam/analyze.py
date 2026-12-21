"""Audit paired traces, reconstruct both rankings and score them without inference."""
import argparse
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import visibility
from visibility import evaluate
from evaluate import NAMES, CLIPS, read, resolve, parse, stats
from rank import rerank
from score import CONTROL, FILES, words, errors, reference, terms
from collect import ARMS

PAIRS = {r["file"]: r for r in read(HERE / "pairs.json")}
REG = {f: dict(text=reference(f)) for f in FILES}
LABELS = dict(paced=CLIPS, regression=REG, pairs=PAIRS)


def load(folder, suite, arm):
    with (folder / f"{suite}-{arm}.jsonl").open(encoding="utf8") as src:
        meta, *rows = map(json.loads, src)
    assert (meta["arm"], meta["suite"]) == (arm, suite)
    data = dict(meta=meta, rows=rows)
    if suite == "paced":
        data["silence"] = rows.pop(0)
        assert data["silence"]["file"] == "silence" and not data["silence"]["events"]
    for row in rows:
        if suite == "paced":
            for e in row["events"]:
                assert e["frame"] <= e["raw_ms"] <= e["resolved_ms"] <= e["ms"]
                assert (e["resolved"], e["score"], e["margin"]) == resolve(e["text"], NAMES)
                assert list(parse(e["resolved"], NAMES)) == e["parsed"]
                for k in ("parsed", "app", "linked", "score", "margin", "resolved", "ms"):
                    del e[k]
        if "candidates" in row:
            # Rescoring is deterministic from the raw strings, scores and partials.
            _, prefixes = observation(row)
            paths = [dict(text=p["text"], logp=p["logp"], eos=p["eos"]) for p in row["candidates"]]
            assert rerank(paths, prefixes, NAMES) == row["selected"] and paths == row["candidates"]
            for p in row["candidates"]:
                for key in ("slot", "agreement", "ranked"):
                    del p[key]
    return data


def collect(folder):
    data = {suite: {a: load(folder, suite, a) for a in ARMS} for suite in LABELS}
    data["parity"] = load(folder, "parity", "width1")
    return data


def observation(row):
    if "events" in row:
        events = row["events"]
        assert events[-1]["final"] and not any(e["final"] for e in events[:-1])
        return events[-1], [e["text"] for e in events[:-1]]
    return row, row["prefixes"]


def validate(data):
    old = read(HERE.parent / "accuracy" / "results.json")["context"]["rows"]
    singles = read(HERE.parent / "accuracy" / "regression.json")
    assert len(old) == len(data["parity"]["rows"]) == 80
    for row, baseline in zip(data["parity"]["rows"], old, strict=True):
        last, _ = observation(baseline)
        assert row["file"] == baseline["file"]
        assert all(row[k] == last[k] for k in ("segment", "frame", "text"))
        assert len(row["candidates"]) == 1
    for suite, labels in LABELS.items():
        assert tuple(data[suite]) == ARMS
        base = data[suite]["greedy"]["rows"]
        assert len(base) == len(labels) and {r["file"] for r in base} == set(labels)
        for arm, run in data[suite].items():
            assert run["meta"]["logical"] == 16
            for i, (row, control) in enumerate(zip(run["rows"], base, strict=True)):
                f = row["file"]
                assert f == control["file"]
                last, prefixes = observation(row)
                greedy, previous = observation(control)
                assert prefixes == previous
                assert (last["frame"], last["segment"]) == (greedy["frame"], greedy["segment"])
                if suite == "paced":
                    prior, partials = observation(old[i])
                    assert f == old[i]["file"] and prefixes == partials and greedy["text"] == prior["text"]
                    assert last["segment"] == prior["segment"] and row["scheduled"] == old[i]["scheduled"]
                    assert [e["frame"] for e in row["events"]] == [e["frame"] for e in old[i]["events"]]
                if suite == "regression":
                    assert not prefixes and greedy["text"] == singles[f]["context"]
                    assert last["segment"] == singles[f]["segment"]
                if arm != "greedy":
                    paths = row["candidates"]
                    assert all(a["logp"] >= b["logp"] for a, b in zip(paths, paths[1:]))
                    selected = rerank([p.copy() for p in paths], prefixes, NAMES)
                    assert row["selected"] == selected and paths[selected]["text"] == last["text"]
                    if arm == "selective" and row["branch"] is None:
                        assert len(paths) == 1 and last["text"] == greedy["text"]
                    else:
                        assert len(paths) == (4 if arm == "beam4" else 2)


def candidates(row):
    if "candidates" in row:
        return [p["text"] for p in row["candidates"]]
    return [observation(row)[0]["text"]]


def pick(row, ranked):
    return candidates(row)[row.get("selected", 0) if ranked else 0]


def corrected(text):
    return resolve(text, NAMES)[0]


def diff(labels, base, output):
    fixed, lost, other = [], [], []
    for f, text in output.items():
        before, after, ref = words(base[f]), words(text), words(labels[f]["text"])
        if before != after:
            (fixed if after == ref else lost if before == ref else other).append(f)
    return dict(fixed=fixed, lost=lost, other=other)


def accuracy(labels, output):
    exact = edits = count = app = total = extra = excal = false_excal = 0
    misses, false = [], []
    for f, text in output.items():
        label = labels[f]
        ref, hyp = words(label["text"]), words(text)
        exact += ref == hyp
        edits += errors(ref, hyp)
        count += len(ref)
        wanted, got = terms(label["text"]), terms(text)
        app += len(wanted & got)
        total += len(wanted)
        extra += bool(got - wanted)
        excal += "excalidraw" in ref and "excalidraw" in hyp
        false_excal += "excalidraw" not in ref and "excalidraw" in hyp
        if CONTROL.fullmatch(label["text"]) and not CONTROL.fullmatch(text.strip()):
            misses.append(f)
        if not CONTROL.fullmatch(label["text"]) and CONTROL.fullmatch(text.strip()):
            false.append(f)
    result = dict(n=len(output), exact=exact, edits=edits, words=count, wer=round(100*edits/count, 2),
                  terms=app, total_terms=total, extra=extra, excal=excal, false_excal=false_excal,
                  missed_controls=misses, false_controls=false)
    if labels is not REG:
        direct = [f for f, r in labels.items() if r["group"] == "compound"]
        hits = [f for f in direct if labels[f]["target"].lower() in words(output[f])]
        result.update(names=len(hits), direct_excal=sum(labels[f]["target"] == "Excalidraw" for f in hits))
    if labels is CLIPS:
        result["prior"] = sum(words(output[f]) == words(r["text"]) for f, r in labels.items()
                              if r["dataset"] == "prior")
        result["new"] = exact - result["prior"]
    if labels is PAIRS:
        result["contrast"] = contrasts(output)
    return result


def contrast_hit(row, text):
    other, = [v["word"] for v in PAIRS.values() if v["pair"] == row["pair"]
              and v["voice"] == row["voice"] and v["word"] != row["word"]]
    hyp = words(text)
    return row["word"].lower() in hyp and other.lower() not in hyp


def contrasts(output):
    """Credit the intended word only if its paired alternative is absent."""
    counts = {}
    matched = {}
    bad = []
    for f, r in PAIRS.items():
        key = r["voice"], r["pair"]
        hit = contrast_hit(r, output[f])
        matched.setdefault(key, []).append(hit)
        category = r["word"] if r["kind"] == "cat" else r["kind"]
        counts[category] = counts.get(category, 0) + hit
        app = parse(output[f], NAMES)[0]
        if app and app != r["target"]:
            bad.append(f)
    assert len(matched) == 24 and all(len(x) == 2 for x in matched.values())
    return dict(**counts, both=sum(all(x) for x in matched.values()), wrong_destinations=bad)


def diagnostics(labels, rows):
    """Isolate the two score terms on the same saved paths, without parameter fitting."""
    scores = {}
    for term in ("slot", "agreement"):
        output = {}
        for row in rows:
            paths = [p.copy() for p in row["candidates"]]
            rerank(paths, observation(row)[1], NAMES)
            best = max(paths, key=lambda p: p["logp"] + p[term])
            output[row["file"]] = corrected(best["text"])
        result = accuracy(labels, output)
        scores[term] = {k: result[k] for k in ("exact", "wer")}
    return scores


def coverage(labels, rows):
    raw = resolved = names = excal = unique = 0
    missing = []
    contrasts_available = {}
    for row in rows:
        label = labels[row["file"]]
        expected = words(label["text"])
        paths = candidates(row)
        unique += len({tuple(words(t)) for t in paths})
        raw += any(words(t) == expected for t in paths)
        possible = [words(corrected(t)) for t in paths]
        resolved += expected in possible
        if expected not in possible:
            missing.append(row["file"])
        if label.get("group") == "compound":
            found = any(label["target"].lower() in p for p in possible)
            names += found
            excal += found and label["target"] == "Excalidraw"
        if labels is REG:
            excal += "excalidraw" in expected and any("excalidraw" in p for p in possible)
        if labels is PAIRS:
            category = label["word"] if label["kind"] == "cat" else label["kind"]
            hit = any(contrast_hit(label, corrected(t)) for t in paths)
            contrasts_available[category] = contrasts_available.get(category, 0) + hit
    return dict(raw=raw, resolved=resolved, unique=unique, names=names, excal=excal,
                contrasts=contrasts_available, absent=missing)


def timing(run):
    rows = run["rows"]
    finals = [r["events"][-1] for r in rows]
    return dict(**evaluate.cost(run),
                endpoint=stats([e["frame"] - CLIPS[r["file"]]["end_ms"]
                                for r, e in zip(rows, finals)]),
                over_budget=sum(e["resolved_ms"] - e["frame"] >= 300 for e in finals),
                prefix_ms=stats([e["cost"] for r in rows for e in r["events"][:-1]]),
                rank_ms=stats([r.get("rank_ms", 0) for r in rows]))


def policy(rows, output):
    # A within-beam counterfactual holds all readiness times fixed.
    adapted = []
    for row in rows:
        events = [dict(e) for e in row["events"]]
        events[-1]["text"] = output[row["file"]]
        for e in events:
            e["resolved"] = corrected(e["text"])
        adapted.append(dict(file=row["file"], events=events))
    return visibility.summarize(adapted)


def analyze(suite, runs):
    labels = LABELS[suite]
    base = {r["file"]: corrected(pick(r, False)) for r in runs["greedy"]["rows"]}
    result = {}
    for arm, run in runs.items():
        rows = run["rows"]
        raw_top = {r["file"]: corrected(pick(r, False)) for r in rows}
        item = dict(coverage=coverage(labels, rows),
                    reranked=sum(r.get("selected", 0) != 0 for r in rows),
                    capped=sum(not p["eos"] for r in rows for p in r.get("candidates", [])),
                    branched=sum(r.get("branch") is not None for r in rows))
        if suite == "paced":
            item["timing"] = timing(run)
        if arm != "greedy":
            item["components"] = diagnostics(labels, rows)
        for ranked in (False, True):
            raw = {r["file"]: pick(r, ranked) for r in rows}
            final = {f: corrected(t) for f, t in raw.items()}
            scores = dict(raw=accuracy(labels, raw), final=accuracy(labels, final),
                          vs_greedy=diff(labels, base, final), vs_top=diff(labels, raw_top, final))
            if suite == "paced":
                scores["policy"] = policy(rows, raw)
            item["ranked" if ranked else "top"] = scores
        result[arm] = item
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-run", type=Path)
    parser.add_argument("--save", type=Path)
    args = parser.parse_args()
    data = collect(args.from_run) if args.from_run else read(HERE / "results.json")
    validate(data)
    if args.save:
        args.save.write_text(json.dumps(data, separators=(",", ":")) + "\n", encoding="utf8")
    print(json.dumps({s: analyze(s, data[s]) for s in LABELS}, indent=2))
