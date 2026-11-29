# Ways to get a red/green signal

Try them roughly in this order; stop at the first one that reaches the bug.

1. **A failing test** at the nearest seam: unit, integration or end-to-end.
2. **A CLI run with a fixture**, diffing output against a known-good copy.
3. **An HTTP script** (curl or a small fetch script) against a dev server on `$PORT`. Other agents run
   servers too, so never use a fixed port, and stop the server when done.
4. **A headless browser script** that drives the page and asserts on the DOM, console or network.
5. **Replay a captured input**: save the real request, payload or event log to a file and push it
   through the code path on its own.
6. **A tiny harness**: one function call into the smallest piece of the system that still fails, with
   the slow or external parts faked.
7. **Randomised inputs**: for "sometimes wrong", generate many inputs and keep the first that fails;
   then shrink it.
8. **Bisect**: if it worked at commit A and fails at B, make the check a script and run
   `git bisect run`.
9. **Differential**: run the same input through the old and new version (or two configs) and diff.

## Making the loop better

- Faster: skip unrelated setup, narrow the test filter, cache fixtures.
- Sharper: assert the specific symptom, not "exit code 0".
- Steadier: pin the clock, seed randomness, isolate the filesystem and network.

## Intermittent failures

Aim for a higher failure rate, not a perfect repro: run the trigger in a loop (100x), in parallel,
under load, with injected delays at suspected race points. One failure in two is debuggable; one in
a hundred is not yet.

## Secrets

Logs and captured requests carry tokens. Replace them with `<redacted>` before quoting anything in a
message, a test fixture or a report.
