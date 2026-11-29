# JWT and token cryptography

A JWT is only as trustworthy as the code that verifies it. Review the verify call, not the token.

## Checklist

- **Pin the algorithm.** The verifier is given the expected algorithm(s) explicitly
  (`algorithms: ["RS256"]` / `["ES256"]` / `["HS256"]`) and never trusts the token's own `alg` header.
- **Reject `none`.** Unsigned tokens fail. Test it: a token with `"alg":"none"` and an empty
  signature must get 401.
- **No algorithm confusion.** If the service uses RSA/EC keys, a token signed with HS256 using the
  *public key* as the HMAC secret must be rejected. This only works when the library picks the
  algorithm from the header; pinning (above) prevents it. Keep asymmetric and symmetric keys in
  separate code paths.
- **Key handling.**
  - HMAC secrets: at least 256 random bits, from a secret store or env, not a word, not the
    framework's example value, not committed. A weak HMAC secret can be cracked offline from a single token.
  - Ignore or strictly allowlist `kid`, `jku`, `x5u`, `jwk` headers. A verifier that fetches keys from
    a URL in the token, or uses an embedded key, accepts anyone's tokens. `kid` must be looked up in
    a fixed key set, never used as a file path or in a SQL query.
  - JWKS fetched only from your configured issuer URL, cached, with rotation handled.
- **Validate claims:** `exp` (required, short-lived access tokens: minutes, not days), `nbf`, `iat`
  sanity, `iss` (exact), `aud` (exact, your service), and `sub` maps to an existing, active user.
  Small clock skew allowance only (≤ 60s).
- **Authorization comes from the server**, not from claims the client could influence. Role claims
  are fine only if your issuer sets them; re-check sensitive permissions against the database.
- **Revocation:** logout, password change and user deactivation must take effect. Short expiry plus
  refresh-token rotation with server-side state, or a denylist of token IDs (`jti`).
- **Transport and storage:** not in URLs; prefer `HttpOnly` cookies for browsers; never logged.
- **Decode ≠ verify.** Grep for `jwt.decode(` / `jose.decodeJwt` / manual base64 parsing used for
  authorization decisions. Decoding without verification is a finding when its output gates access.
- **JWE/encryption:** don't use JWT payloads for secrets unless encrypted; remember a signed JWT is
  readable by anyone.

## Other token crypto

- Random values for tokens, IDs, nonces from a CSPRNG (`crypto.randomBytes`, `crypto.getRandomValues`,
  `secrets`), never `Math.random`, timestamps or UUIDv1.
- Compare secrets, MACs and tokens in constant time (`timingSafeEqual`, `hmac.compare_digest`).
- Signed cookies/URLs: HMAC with a server key, includes expiry and purpose, verified before use.
- Passwords are hashed (see `authn.md`), not encrypted.
- No custom crypto; AES in GCM (or a library's sealed box), unique nonces, no ECB.

## Proving it (local test environment only)

Use a JWT library in a short local script to craft the test tokens; never hand-assemble base64.

```
alg none:      header {"alg":"none"}, payload with sub of user B, empty signature   → expect 401
confusion:     HS256 token signed with the service's public key PEM as secret       → expect 401
expired:       valid signature, exp in the past                                      → expect 401
wrong aud:     token issued for another client of the same issuer                    → expect 401
tampered:      change sub, keep signature                                            → expect 401
```

Any 200 is a finding; write the failing case as a test next to the auth middleware.
