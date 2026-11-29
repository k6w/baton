# Flaky tests

## Confirm and measure

Run the single test in a loop (e.g. 50 times, then in parallel with the rest of the suite). Record
the failure rate and the failure message. A fix is proven only when the same loop passes every time.

## Common causes and fixes

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Fails near midnight, month end, in CI only | real clock, time zone | inject the clock, pin TZ |
| Fails only with other tests | shared state, leftover files, global mocks | fresh state per test, restore globals, unique temp dirs |
| Fails under load or in parallel | fixed ports, shared temp paths | port 0 / `$PORT`, per-test directories |
| Fails "sometimes" with async code | sleeps instead of waiting on a condition | await the event or poll a condition with a timeout |
| Different order of results | relying on map/set/readdir order | sort before asserting |
| Random data | unseeded randomness | seed it and print the seed on failure |
| Timeouts on a slow machine | budget too tight | raise the per-test timeout for genuinely slow tests; speed up the rest |
| Network | real external calls | fake the boundary (see mocking.md) |

## Never

- Add blind retries or longer sleeps and call it fixed.
- Mark it skipped without telling the lead which test, why, and the failure rate.
- Assume it is the test: a race that shows in a test can show in production. If the code is at
  fault, switch to the `debugging` skill.
