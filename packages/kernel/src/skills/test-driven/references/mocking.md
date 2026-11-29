# Mocking at the edges

## Fake these

- Outgoing HTTP and third-party SDKs (payments, email, model APIs).
- Time and timers: inject a clock or use the runner's fake timers.
- Randomness and IDs: pass a seed or a generator.
- The filesystem and database only when a real temporary one is slow or impossible; a temp dir or an
  in-memory database is usually better than a mock.

## Don't fake these

- Your own modules, classes and helpers. Test them together through the public seam.
- The thing under test, or anything it owns.
- Data types and pure functions; just use them.

## Make the edge easy to fake

- **Pass dependencies in** (a parameter, a constructor argument, a context object) instead of
  constructing them inside the function. Then the test hands in a fake and the code is unchanged.
- **One function per external operation** (`getUser(id)`, `createOrder(data)`) rather than a single
  generic `request(method, url, body)`. Each fake then returns one shape and needs no branching.
- **Return results instead of mutating** where you can; a returned value needs no spy.

## Fakes over mocks

A small hand-written fake (an in-memory store with the same interface) usually beats a mocking
library that records calls: the test asserts on outcomes, and the fake survives refactors. Assert
on calls to a fake only when the call *is* the behaviour (an email was sent, once, to this address).

## Contract check

When you fake a boundary, keep at least one test (possibly slower, possibly opt-in) that runs
against the real thing or a recorded response, so the fake cannot drift from reality unnoticed.
