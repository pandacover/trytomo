"""Offline summary of one visual matching run. Times in milliseconds."""

from collections import Counter, defaultdict
import json
from pathlib import Path
from statistics import median
import sys

source = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name('results.jsonl')
groups = defaultdict(list)
for line in source.read_text().splitlines():
    row = json.loads(line)
    groups[row['arm']].append(row)

for arm, rows in groups.items():
    print(arm, 'returned tiers or errors', dict(Counter(r.get('tier', r['status']) for r in rows)))
    valid = [r for r in rows if r['status'] == 'ok']
    blocks = defaultdict(list)
    for row in rows:
        blocks[row['block']].append(row)
    completed = [block for block in blocks.values()
                 if sorted(r['step'] for r in block) == [0, 1, 2]
                 and all(r.get('correct') for r in block)]
    print('  correct clicks', sum(r['correct'] for r in valid), '/', len(rows),
          'completed sets', len(completed), '/', len(blocks))
    if valid:
        print('  median action', median(r['actionMs'] for r in valid),
              'response', median(r['ms'] for r in valid),
              'setup', median(r['setupMs'] for r in valid if not r['step']))
        print('  total request bytes', sum(r['bytes'] for r in valid))
    if completed:
        totals = [sum(r['ms'] + r['setupMs'] for r in block) for block in completed]
        print('  completed set times', totals, 'median', median(totals))
