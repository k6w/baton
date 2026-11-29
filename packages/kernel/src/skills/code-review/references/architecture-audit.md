# Architecture and maintainability audit

For a large change, or when the lead asks for a design review rather than a diff review. Report the
few items that would cost the most to leave, each with the code it points at and the concrete cost
(a bug it invites, a change it makes painful). The no-proof-no-finding rule still applies: "this will
hurt" needs a real change request or bug that it makes harder.

## Module shape

- **Depth**: does each module hide a lot behind a small interface, or does its interface mirror its
  insides? Deletion test: if the module vanished, would complexity reappear across many callers (it
  earns its keep) or simply disappear (it was a pass-through)?
- **Honest interface**: can a caller use it correctly from its name and signature, or must they know
  call order, magic values, or which flags may be combined?
- **Seams**: is there an interface where behaviour really varies (two real implementations, or a real
  one plus a test fake)? A seam with one implementation and no test use is speculation.
- **Testability**: dependencies passed in rather than built inside; results returned rather than side
  effects buried in the middle.

## Cost of change

- **Scattered change**: one logical change forces edits in many files. What changes together should
  live together.
- **Mixed reasons**: one file edited for several unrelated reasons. Split by reason, not by length.
- **Values travelling in packs**: the same few values always passed together; a type wants to exist.
- **Stringly typed**: strings or bare numbers standing in for domain ideas that carry rules.
- **Repeated branching**: the same switch on the same kind of thing recurs in several places.
- **Long navigation**: `a.b().c().d()` chains that tie callers to internal structure.

## Upkeep

- Dead code, commented-out code, unused exports and options.
- Names that don't say what a thing does. If no honest name comes, the design is unclear.
- Errors surfaced to someone who can act on them, never swallowed.
- Docs and comments that the change made untrue.

## Reporting

Rank by cost. For each: where, what it costs, and the smallest move that fixes it (often a deletion or
a merge). A large restructuring is not a blocker on this change; suggest it to the lead as a separate
task to plan (`planning`), and carry it out with `lean-code`.
