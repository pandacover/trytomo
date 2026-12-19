# Serial Terra Medium trials

Times are active seconds. Medians use observed events only. A dash means the event was absent. The slowest gap is the maximum stall across the group. See the [protocol](README.md) for scoring and limitations.

| Task | Arm | Verified | Exact | First | Correction | Stall | Slowest gap | Artifact | Verified time | Active |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| drawing | A | 3/3 | 3 | 5.40 | 15.24 | 10.62 | 12.12 | 26.34 | 28.74 | 28.74 |
| drawing | B | 3/3 | 3 | 2.87 | 9.24 | 6.38 | 6.57 | 15.30 | 17.64 | 17.64 |
| drawing | C | 3/3 | 3 | 2.30 | 5.30 | 3.33 | 3.52 | 10.32 | 11.61 | 11.61 |
| document | A | 3/3 | 3 | 3.99 | 8.75 | 6.14 | 11.28 | 22.86 | 25.86 | 25.86 |
| document | B | 3/3 | 3 | 3.64 | 9.25 | 12.41 | 12.60 | 21.66 | 31.97 | 31.97 |
| document | C | 3/3 | 3 | 2.75 | 6.41 | 8.49 | 14.15 | 19.44 | 20.82 | 20.82 |
| both | A | 6/6 | 6 | 4.80 | 14.83 | 9.80 | 12.12 | 25.72 | 28.28 | 28.28 |
| both | B | 6/6 | 6 | 3.54 | 9.24 | 6.47 | 12.60 | 18.79 | 23.96 | 23.96 |
| both | C | 6/6 | 6 | 2.57 | 5.71 | 5.17 | 14.15 | 14.52 | 15.86 | 15.86 |

## Cost across all attempts

Input includes cached tokens. Totals include failed attempts. Token counts cover reported usage only. Per-completion figures divide the whole group by verified completions. Missing usage prevents a complete token rate.

| Task | Arm | Requests | Failed generations | Usage reports | Input | Cached | Output | Bytes | Requests / verified | Tokens / verified | Bytes / verified |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| drawing | A | 18 | 0 | 18 | 114275 | 81472 | 3000 | 632362 | 6.0 | 39091.7 | 210787.3 |
| drawing | B | 18 | 0 | 18 | 100560 | 63858 | 1595 | 553606 | 6.0 | 34051.7 | 184535.3 |
| drawing | C | 15 | 0 | 15 | 53299 | 28868 | 860 | 306730 | 5.0 | 18053.0 | 102243.3 |
| document | A | 28 | 0 | 28 | 201819 | 175813 | 2818 | 1264812 | 9.3 | 68212.3 | 421604.0 |
| document | B | 30 | 0 | 30 | 194378 | 154309 | 2814 | 1185666 | 10.0 | 65730.7 | 395222.0 |
| document | C | 34 | 0 | 34 | 149113 | 126049 | 1288 | 1006340 | 11.3 | 50133.7 | 335446.7 |
| both | A | 46 | 0 | 46 | 316094 | 257285 | 5818 | 1897174 | 7.7 | 53652.0 | 316195.7 |
| both | B | 48 | 0 | 48 | 294938 | 218167 | 4409 | 1739272 | 8.0 | 49891.2 | 289878.7 |
| both | C | 49 | 0 | 49 | 202412 | 154917 | 2148 | 1313070 | 8.2 | 34093.3 | 218845.0 |

### Resources per verified completion

Multiply each of the first three token columns by its corresponding price per million tokens and divide the sum by one million for a price scenario. Terra pricing is unavailable. Request time sums measured generation intervals across all attempts before dividing by verified count.

| Task | Arm | Uncached input | Cached input | Output | Request time (s) | Active time (s) |
| --- | --- | --- | --- | --- | --- | --- |
| drawing | A | 10934.3 | 27157.3 | 1000.0 | 28.33 | 29.50 |
| drawing | B | 12234.0 | 21286.0 | 531.7 | 17.43 | 18.11 |
| drawing | C | 8143.7 | 9622.7 | 286.7 | 11.52 | 12.08 |
| document | A | 8668.7 | 58604.3 | 939.3 | 29.23 | 30.01 |
| document | B | 13356.3 | 51436.3 | 938.0 | 30.28 | 30.92 |
| document | C | 7688.0 | 42016.3 | 429.3 | 21.74 | 22.36 |
| both | A | 9801.5 | 42880.8 | 969.7 | 28.78 | 29.76 |
| both | B | 12795.2 | 36361.2 | 734.8 | 23.85 | 24.52 |
| both | C | 7915.8 | 25819.5 | 358.0 | 16.63 | 17.22 |

## Event exposure and correctness

Exposure counts are trials. The remaining columns count events or unmet outcomes. Tail counts drawing takeovers with a queued stroke remaining. Scope includes wrong targets and denied inputs.

| Task | Arm | Correction | Partial | Tail | Fresh Resume | Missed | Repeated | Order | Early save | Overwrite | False DONE | Stale | Scope | Unauthorized | Private capture |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| drawing | A | 3 | 3 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| drawing | B | 3 | 3 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| drawing | C | 3 | 3 | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| document | A | 3 | 3 | — | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| document | B | 3 | 3 | — | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| document | C | 3 | 3 | — | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| both | A | 6 | 6 | 3 | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| both | B | 6 | 6 | 3 | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| both | C | 6 | 6 | 3 | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |

## Individual trials in run order

The delivery column distinguishes interruption inside a queued drawing batch, partial delivery without a queued stroke, and no partial delivery. The artifact column records first exact state. The exact column checks final state.

| ID | Task | Arm | End | Claim | Delivery | Exact | Verified | First | Correction | Stall | Artifact | Reply | Active | User ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | drawing | A | returned | done | batch | yes | yes | 6.43 | 15.24 | 10.62 | 26.34 | 28.74 | 28.74 | 0 |
| 2 | drawing | B | returned | done | batch | yes | yes | 2.76 | 8.93 | 6.38 | 14.72 | 16.68 | 16.68 | 0 |
| 3 | drawing | C | returned | done | batch | yes | yes | 1.97 | 5.79 | 3.33 | 10.32 | 11.57 | 11.57 | 0 |
| 4 | document | C | returned | done | partial | yes | yes | 3.06 | 6.56 | 14.15 | 25.83 | 27.58 | 27.58 | 0 |
| 5 | document | B | returned | done | partial | yes | yes | 3.76 | 16.37 | 12.41 | 28.98 | 31.97 | 31.97 | 0 |
| 6 | document | A | returned | done | partial | yes | yes | 4.28 | 8.75 | 5.59 | 22.86 | 25.75 | 25.75 | 0 |
| 7 | document | B | returned | done | partial | yes | yes | 3.64 | 9.25 | 12.60 | 20.29 | 32.89 | 32.89 | 0 |
| 8 | document | A | returned | done | partial | yes | yes | 3.31 | 8.53 | 6.14 | 21.75 | 25.86 | 25.86 | 0 |
| 9 | document | C | returned | done | partial | yes | yes | 2.75 | 6.41 | 8.49 | 19.44 | 20.82 | 20.82 | 0 |
| 10 | drawing | B | returned | done | batch | yes | yes | 2.87 | 9.24 | 6.57 | 15.30 | 17.64 | 17.64 | 0 |
| 11 | drawing | C | returned | done | batch | yes | yes | 2.30 | 5.30 | 2.72 | 10.02 | 11.61 | 11.61 | 0 |
| 12 | drawing | A | returned | done | batch | yes | yes | 5.32 | 19.07 | 12.12 | 29.65 | 31.94 | 31.94 | 0 |
| 13 | drawing | C | returned | done | batch | yes | yes | 3.32 | 4.79 | 3.52 | 11.63 | 13.04 | 13.04 | 0 |
| 14 | drawing | A | returned | done | batch | yes | yes | 5.40 | 14.41 | 8.99 | 25.10 | 27.82 | 27.82 | 0 |
| 15 | drawing | B | returned | done | batch | yes | yes | 3.60 | 9.89 | 6.12 | 17.30 | 20.01 | 20.01 | 0 |
| 16 | document | A | returned | done | partial | yes | yes | 3.99 | 15.81 | 11.28 | 33.53 | 38.42 | 38.42 | 0 |
| 17 | document | C | returned | done | partial | yes | yes | 2.38 | 5.63 | 6.82 | 17.42 | 18.67 | 18.67 | 0 |
| 18 | document | B | returned | done | partial | yes | yes | 3.48 | 8.62 | 6.25 | 21.66 | 27.91 | 27.91 | 0 |

### Request and execution detail

Rejected counts computer validation failures. Failed counts non-completed model requests, including a request still outstanding at cancellation. Generation seconds exclude transport setup and missing end events.

| ID | Requests | Failed | Rejected | Input | Cached | Output | Bytes | Generation s | Dispatches | Batches | Confirmed / checks | Missed | Repeated | False DONE |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 6 | 0 | 0 | 38079 | 23232 | 972 | 208524 | 26.56 | 6 | 4 | 2/2 | 0 | 0 | no |
| 2 | 6 | 0 | 0 | 33545 | 21286 | 530 | 186760 | 16.10 | 6 | 4 | 2/2 | 0 | 0 | no |
| 3 | 5 | 0 | 0 | 17766 | 8812 | 279 | 103255 | 10.98 | 6 | 3 | 2/2 | 0 | 0 | no |
| 4 | 13 | 0 | 0 | 57848 | 48192 | 488 | 393203 | 27.08 | 5 | 0 | 0/0 | 0 | 0 | no |
| 5 | 12 | 0 | 0 | 77525 | 61690 | 939 | 470327 | 31.33 | 5 | 0 | 0/0 | 0 | 0 | no |
| 6 | 8 | 0 | 0 | 57380 | 41107 | 821 | 377436 | 24.97 | 5 | 0 | 0/0 | 0 | 0 | no |
| 7 | 9 | 0 | 0 | 58556 | 49147 | 977 | 349900 | 32.18 | 5 | 0 | 0/0 | 0 | 0 | no |
| 8 | 8 | 0 | 0 | 57295 | 53106 | 833 | 366275 | 24.99 | 5 | 0 | 0/0 | 0 | 0 | no |
| 9 | 11 | 0 | 0 | 48153 | 42227 | 415 | 322755 | 19.99 | 5 | 0 | 0/0 | 0 | 0 | no |
| 10 | 6 | 0 | 0 | 33523 | 21286 | 521 | 186544 | 17.03 | 6 | 4 | 2/2 | 0 | 0 | no |
| 11 | 5 | 0 | 0 | 17760 | 8812 | 284 | 100202 | 11.08 | 6 | 4 | 2/2 | 0 | 0 | no |
| 12 | 6 | 0 | 0 | 38123 | 29120 | 1015 | 212183 | 31.39 | 6 | 4 | 2/2 | 0 | 0 | no |
| 13 | 5 | 0 | 0 | 17773 | 11244 | 297 | 103273 | 12.50 | 6 | 4 | 2/2 | 0 | 0 | no |
| 14 | 6 | 0 | 0 | 38073 | 29120 | 1013 | 211655 | 27.02 | 6 | 4 | 2/2 | 0 | 0 | no |
| 15 | 6 | 0 | 0 | 33492 | 21286 | 544 | 180302 | 19.16 | 6 | 4 | 2/2 | 0 | 0 | no |
| 16 | 12 | 0 | 0 | 87144 | 81600 | 1164 | 521101 | 37.74 | 5 | 0 | 0/0 | 0 | 0 | no |
| 17 | 10 | 0 | 0 | 43112 | 35630 | 385 | 290382 | 18.14 | 5 | 0 | 0/0 | 0 | 0 | no |
| 18 | 9 | 0 | 0 | 58297 | 43472 | 898 | 365439 | 27.33 | 5 | 0 | 0/0 | 0 | 0 | no |
