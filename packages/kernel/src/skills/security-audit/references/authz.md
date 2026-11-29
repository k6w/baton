# Authorization, IDOR and multi-tenancy

Authentication says who you are; authorization says what you may touch. Most real data leaks are
missing authorization on one endpoint among fifty that have it.

## Setup for proof

Two accounts in the same role (A, B), one lower-privilege account (viewer), one admin, and if the
app is multi-tenant a second tenant (T2) with its own user. Seed each with recognisable data
("A-invoice-1", "B-secret-note") so a leak is unambiguous.

## What to check

**Object access (IDOR)**
- Every handler that receives an identifier (path, query, body, header, GraphQL argument, websocket
  message, file name) must load the object *scoped to the caller* (`where id = ? and owner_id = ?`)
  or check ownership after loading. Grep for `findById`, `findUnique({ id`, `get(id)`, `/:id`.
- Unguessable IDs (UUIDs) are not authorization; they leak through URLs, logs, emails and shares.
- Return 404 (not 403) for objects the caller can't see, so existence isn't confirmed.
- Nested resources: `/projects/:p/tasks/:t` must check that task `t` belongs to project `p` *and*
  that the caller can see `p`. Checking only `p` lets a caller pair their project with anyone's task.
- Writes as well as reads: update, delete, restore, duplicate, share, export, "mark as read".
- Bulk endpoints check every ID in the batch, not just the first.
- Mass assignment: body fields like `ownerId`, `role`, `tenantId`, `isAdmin`, `price`, `verified`
  must not be writable by the client. Look for `update(req.body)` / spread of the request into a model.

**Lists, search and side channels**
- List, search, autocomplete, export, analytics and count endpoints apply the same scope as detail
  endpoints. Filters supplied by the client (`?ownerId=`, `?tenant=`) are not a scope.
- GraphQL: authorization in resolvers for every field and connection, not only on the top-level
  query; nested relations (`user { team { members { email } } }`) are the usual hole. Introspection
  in production exposes the map.
- Files: signed URLs expire and are scoped; download handlers check the owner; storage buckets are
  private by default.
- Webhooks and callbacks verify signatures and never act on an ID without checking it belongs to
  the sender.

**Function-level access**
- Admin routes are protected on the server, not just hidden in the UI. Check every route in the
  admin router, including ones added later and API-only ones.
- Role checks happen in one place (middleware/policy), with deny-by-default; a new route without a
  policy should fail closed.
- Ownership vs role: an "editor" in tenant T1 must not be an editor in T2.
- State-based rules: can a user act on an object in a state that should forbid it (edit a submitted
  order, refund twice, approve their own request)?

**Multi-tenancy**
- Tenant comes from the session/token, never from a client header or subdomain alone without a
  membership check.
- Background jobs, caches and search indexes carry the tenant key; cache keys include it.
- Database row-level security, if used: policies on every table, and the app connects with a role
  that can't bypass them.
- Shared stores (vector DBs, object storage prefixes, analytics) filter by tenant on the server side.

## Proving it

```
as A:  GET /api/notes/<B's note id>          expect 404 → got 200 with "B-secret-note"  = finding
as viewer: DELETE /api/projects/<A's id>     expect 403 → got 204, project gone          = finding
as T1 user: GET /api/search?q=B-secret        expect no hits → got T2's note             = finding
```

Write the check as a test while you're there: it's both the proof and the regression guard.

## Fixes that hold

- Scope queries by the caller in the data layer (a repository function that requires the session),
  so a new endpoint can't forget it.
- Central policy (`can(user, "update", invoice)`) called by every handler; tests that iterate over
  all routes with an unauthorized user and expect 401/403/404.
- Allowlist writable fields per role (schema/DTO), never spread request bodies into models.
- Database-level enforcement (RLS, tenant-scoped connections) as a second line.
