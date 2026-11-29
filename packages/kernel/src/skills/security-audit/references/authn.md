# Authentication, sessions, OAuth, MFA and password reset

Every flow that can end in "you are now logged in as X" is part of authentication: login, signup,
OAuth/SSO callbacks, magic links, password reset, email change, invite acceptance, MFA recovery,
remember-me, impersonation. Review all of them; attackers use the weakest.

## Passwords and login

- Hashing with a slow, salted algorithm (argon2id, scrypt, bcrypt with a sensible cost); never
  plain SHA/MD5, never reversible encryption.
- Rate limits and lockout/backoff per account *and* per IP on login, reset requests, OTP verification
  and signup. Check they can't be sidestepped by changing case (`A@x.com` vs `a@x.com`), adding
  whitespace, or rotating a client-supplied IP header (`X-Forwarded-For` trusted only from your proxy).
- Same response and similar timing for "unknown user" and "wrong password" if account existence is
  sensitive; signup and reset often leak it anyway: decide and be consistent.
- Email/username normalisation is identical at signup, login and reset (Unicode lookalikes, case,
  dots in Gmail addresses), so two people can't own "the same" identifier.
- Signup can't claim an existing account (unverified email takeover: attacker signs up with the
  victim's email before the victim, then the victim's later OAuth login merges into it). Require
  verification before linking.

## Sessions

- Session IDs: random (≥128 bits), regenerated on login and privilege change (prevents fixation),
  invalidated on logout server-side, and on password change/reset (all other sessions too).
- Cookies: `HttpOnly`, `Secure`, `SameSite=Lax` or `Strict`, narrow `Path`/`Domain`; no session ID in URLs.
- Idle and absolute timeouts exist. Remember-me tokens are separate, rotated on use, revocable.
- State-changing requests with cookie auth have CSRF protection.
- Tokens stored in `localStorage` are readable by any XSS: prefer cookies for browser sessions.
- Impersonation/"log in as" is admin-only, logged, visibly marked in the UI, and can't be chained.

## Password reset

- Token: random, single-use, short expiry (≤ 1 hour), stored hashed, bound to the account, and
  invalidated when used, when a new one is issued and when the password changes.
- The reset link's host comes from configuration, **never** from the request's `Host` or
  `X-Forwarded-Host` header (otherwise an attacker can make the victim's reset email point to their server).
- The endpoint that consumes the token takes the account from the token, not from a separate
  `email`/`userId` field in the form.
- Response doesn't include the token; no token in logs, analytics or `Referer` (reset page sets
  `Referrer-Policy: no-referrer` and doesn't load third-party scripts).
- Requests are rate limited; resetting doesn't bypass MFA unless that's a deliberate, documented recovery path.
- After reset: other sessions are revoked and the user is notified.

## Email change and account recovery

- Changing email or phone requires re-authentication (current password or MFA) and confirmation at
  the *new* address; notify the *old* address with a way to undo.
- Recovery codes are single-use, hashed, and their use is notified.
- Support/admin recovery paths are as strong as the normal path.

## MFA

- Verification is enforced on the server for every session that needs it: the "MFA pending" state
  must not grant access to any API besides the MFA step (check by calling an API with the
  half-logged-in session).
- OTP codes: rate limited (a 6-digit code falls to brute force without limits), single use, short
  window, compared in constant time; the counter isn't reset by requesting a new code.
- The response to a wrong code can't be flipped client-side to success (the client never decides).
- Enrolment requires an authenticated, recently verified session; disabling MFA requires MFA.
- "Remember this device" tokens are random, bound to the user, and revocable.
- Fallbacks (SMS, email, backup codes) are no weaker than they need to be, and listed in the report.

## OAuth / OIDC / SSO (as a client)

- `state` parameter: random, bound to the user's session, checked on callback (CSRF login).
- PKCE (`S256`) for public clients and recommended for all.
- `redirect_uri` registered exactly; no wildcard or prefix matching; no open redirect on your own
  domain that a registered URI could bounce through.
- Exchange the code server-side; never accept an access token from the client as proof of identity
  without validating it was issued *for your client* (`aud`/`azp`).
- With OIDC: validate the ID token's signature, `iss`, `aud`, `exp`, `nonce`.
- Account linking by email only if the provider asserts the email is verified, and preferably only
  after the user confirms while logged in. Link by the provider's stable subject (`sub`), not by email.
- Scopes requested are the minimum. Refresh tokens are stored encrypted and revocable.
- SAML: signature verified on the assertion (not just the response), audience and recipient checked,
  replay prevented; XML parser hardened (no external entities).

## As an OAuth provider

- Codes single-use and short-lived; client secrets compared in constant time; refresh-token rotation
  with reuse detection; consent screen can't be framed (clickjacking).

## Proving it (examples)

```
reset: POST /forgot with Host: attacker.test → email link points to attacker.test   = finding (host header)
mfa:   log in with password only, then GET /api/me with that session → 200            = finding (MFA not enforced)
otp:   200 requests to /verify-otp in 60s, no 429                                     = finding (brute-forceable)
oauth: callback with state missing/mismatched → logged in                              = finding (login CSRF)
```
