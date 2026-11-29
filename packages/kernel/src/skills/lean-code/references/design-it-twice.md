# Design it twice

The first interface that comes to mind is rarely the best one; it is just the first. For anything other
code will depend on, spend a few minutes on alternatives before writing the implementation.

## When

- A new module, service boundary, public function or data format.
- Changing an interface with several callers.
- Not for private helpers, one-off scripts, or code nothing else will call.

## How

1. **Write down the job** in one or two sentences, and the two or three callers you know of (real
   call sites, not imagined ones).
2. **Sketch two or three different shapes.** Make them differ on a real axis, for example:
   - one call that does everything vs. a few composable steps;
   - plain data in and out vs. a stateful object;
   - the caller passes in its dependencies vs. the module finds them;
   - push (callbacks, events) vs. pull (the caller asks);
   - general (handles many cases) vs. specific (exactly today's case).
   For each, write the signatures and how each known caller would look using it. Skip the bodies.
3. **Compare** on:
   - what a caller has to know to use it correctly (fewer concepts wins);
   - how a test would exercise it (through the interface alone, with only boundary fakes);
   - what the most likely next change would cost;
   - how much of the complexity it hides vs. pushes onto callers.
4. **Pick one**, possibly a blend, and record the reason in a sentence (in your report, or in a
   comment if the reason isn't obvious from the code).

## Signs you picked well

- Callers read like a description of what they want, not of how the module works.
- The common case is one call with few arguments; rarer cases are possible without bloating it.
- Errors are either impossible by construction or surfaced in one clear way.
- Deleting the module would push real complexity back into every caller.

## In a team of agents

If the interface is shared between workers (one builds it, others call it), settle it before they
start: the lead should put the agreed signatures in each task (see `planning`). Changing a shared
interface mid-flight means messaging every worker that depends on it.
