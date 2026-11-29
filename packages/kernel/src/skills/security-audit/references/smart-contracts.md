# Smart contracts (brief)

On-chain code is public, immutable once deployed (unless upgradeable), and holds money directly.
Prove findings with a test in the project's framework (Foundry/Hardhat) on a local chain or fork,
never on a live network.

## Checklist

- **Access control:** every state-changing function that should be restricted has a modifier/check
  (`onlyOwner`, roles). Initialisers can be called only once and are called in the deploy script
  (an uninitialised proxy implementation can be taken over). No `tx.origin` for auth.
- **Reentrancy:** state updated before external calls (checks-effects-interactions) or a reentrancy
  guard; watch token callbacks (ERC-777 hooks, ERC-721/1155 `onReceived`) and cross-function /
  read-only reentrancy through view functions other protocols rely on.
- **External calls:** return values of low-level `call` and of non-standard ERC-20 `transfer` checked
  (use a safe-transfer wrapper); no unbounded loops over user-controlled arrays (gas DoS); pull over push payments.
- **Arithmetic and precision:** rounding direction favours the protocol; division before
  multiplication; `unchecked` blocks justified; token decimals handled; share/asset conversions
  resistant to first-depositor inflation (virtual shares or a minimum deposit).
- **Oracles and prices:** no spot prices from a single DEX pool (flash-loan manipulable); use TWAP or
  a robust feed; check staleness and sequencer uptime on L2s.
- **Signatures:** include chain ID, contract address and nonce (EIP-712) to prevent replay; reject
  malleable signatures (use a vetted ECDSA library); check `ecrecover` didn't return zero.
- **Upgradeability:** storage layout compatible between versions; upgrade authority is a multisig or
  timelock; implementation contract can't be self-destructed or initialised by anyone.
- **Front-running/MEV:** slippage limits and deadlines on swaps; commit-reveal where ordering matters.
- **Centralisation:** admin keys that can drain or pause funds are documented risks, reported as such
  (severity depends on the threat model, usually not a vulnerability by itself).
- **Token assumptions:** fee-on-transfer, rebasing, tokens with blocklists or hooks, tokens returning
  false instead of reverting.

## Tooling

Static analysis (`slither .`), the project's tests with coverage, fuzz/invariant tests (Foundry
`invariant_` tests for "total shares == sum of balances" style properties). A finding is a failing
test that shows the loss or the unauthorised state change.
