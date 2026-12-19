# Time from the first new instruction

Milliseconds from confirmed guidance to the first field change, first correct prefix of the final target, stable exact text, and return. Each timing is a median across verified runs. Clean and live use Terra. Clean removes the redundant screenshot error. Replay uses matched delays. All timings include any time spent in the buffer. The last two columns show paired differences for stable exact text and how often this policy reached it first. A negative difference means faster. The difference of the two policy medians can differ from the median of paired differences.

| Source | Task | Policy | Verified | First | Useful | Exact | Return | Median paired difference | Won pairs |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| clean | correct | current | 6/6 | 2668 | 2668 | 2668 | 4127 | -3294.5 | 6/6 |
| clean | correct | defer | 6/6 | 1267 | 6173.5 | 6173.5 | 7424 | 3294.5 | 0/6 |
| clean | append | current | 4/4 | 2696.5 | 2696.5 | 2696.5 | 4336 | 180 | 2/4 |
| clean | append | defer | 4/4 | 933 | 933 | 2589 | 4169 | -180 | 2/4 |
| live | correct | current | 6/6 | 2561 | 2561 | 2561 | 3917 | -1218.5 | 6/6 |
| live | correct | defer | 6/6 | 1031.5 | 3755.5 | 3755.5 | 5453 | 1218.5 | 0/6 |
| live | append | current | 4/4 | 2413 | 2413 | 2413 | 3957.5 | -703.5 | 4/4 |
| live | append | defer | 4/4 | 1232 | 1232 | 3207 | 4869 | 703.5 | 0/4 |
| replay | correct | current | 4/4 | 3142.5 | 3142.5 | 3142.5 | 5334 | -222 | 4/4 |
| replay | correct | defer | 4/4 | 1114.5 | 3363.5 | 3363.5 | 5556.5 | 222 | 0/4 |
| replay | append | current | 4/4 | 3140 | 3140 | 3140 | 5335.5 | -101.5 | 4/4 |
| replay | append | defer | 4/4 | 1115 | 1115 | 3245 | 5433.5 | 101.5 | 0/4 |
| replay | burst | current | 4/4 | 7051 | 7051 | 7051 | 9212 | -305.5 | 4/4 |
| replay | burst | defer | 4/4 | 1114.5 | 1114.5 | 7352.5 | 9515 | 305.5 | 0/4 |

clean · A appeared after the correction in 6/6 deferred runs. It remained visible for a median 4178 ms.

live · A appeared after the correction in 6/6 deferred runs. It remained visible for a median 2384 ms.

replay · A appeared after the correction in 4/4 deferred runs. It remained visible for a median 2032 ms.
