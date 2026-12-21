"""Native CPU microbenchmark for offline policy simulation on stored hypotheses."""
from pathlib import Path
from statistics import median
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from evaluate import ARMS, NAMES, read, simulate


if __name__ == "__main__":
    data = read(HERE / "results.json")
    for name, (decoder, sound, speculative) in list(ARMS.items())[:5]:
        rows = data[decoder]["rows"]
        n = sum(len(r["events"]) for r in rows)
        elapsed = []
        for _ in range(5):
            start = time.process_time_ns()
            for _ in range(50):
                for row in rows:
                    simulate(row["events"], NAMES, sound, speculative)
            elapsed.append((time.process_time_ns()-start)/50/n/1000)
        print(name, "median CPU microseconds per update", round(median(elapsed),2))
