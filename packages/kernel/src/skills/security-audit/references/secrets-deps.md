# Secrets, logs and dependencies

## Secrets in code and history

- Search the working tree **and history**: a key deleted in a later commit is still in the repo.
  Use a secret scanner if available (`gitleaks detect`, `trufflehog git file://.`); otherwise grep for
  high-signal patterns: `-----BEGIN .*PRIVATE KEY-----`, `AKIA[0-9A-Z]{16}`, `ghp_`/`github_pat_`,
  `xox[bap]-`, `sk_live_`, `sk-` prefixes, `AIza`, `password\s*[:=]`, connection strings with
  credentials (`://user:pass@`).
- Typical hiding places: `.env*` committed by mistake, `config/*.json`, test fixtures, notebooks
  with output cells, Dockerfiles (`ENV`, `ARG`, copied files), docker image layers, CI files,
  mobile/desktop bundles, source maps, `*.tfstate`, `.npmrc`/`.pypirc`, IDE configs.
- **Client bundles are public.** Anything in frontend code or `NEXT_PUBLIC_`/`VITE_`/`PUBLIC_`
  variables is readable by everyone. Only publishable keys belong there (and those need
  domain/usage restrictions server-side).
- Report location and type, never the value (first 4 characters at most). The fix is always:
  **rotate the credential**, then remove it, then add a scanner to CI/pre-commit. Removing from
  history without rotating doesn't help.
- `.gitignore` covers `.env`, keys, local configs; a `.env.example` holds placeholder values only.

## Secrets in logs and errors

- Request/response logging that includes `Authorization`, cookies, bodies of login/reset/payment
  requests, or full URLs with tokens in the query string.
- Error handlers that return stack traces, SQL, internal hostnames or config in production responses.
- Exceptions that serialise whole objects (a user record with password hash, a config with keys).
- Analytics/telemetry and third-party error trackers receiving PII or tokens; check scrubbing rules.
- CI logs: commands that echo env, `set -x` in scripts that use secrets, debug flags.
- Fix: structured logging with an allowlist of fields or a redaction layer at the logger, generic
  error responses with a correlation ID, and a test that a login request's log line contains no password.

## Dependencies

- Run the ecosystem's audit (`npm audit --omit=dev`, `bun audit` where available, `pnpm audit`,
  `pip-audit`, `cargo audit`, `govulncheck ./...`, `bundle audit`, `osv-scanner -r .`). A CVE is a
  finding only if the vulnerable function is reachable in this project with attacker input: say
  which code path uses it, or list it under hardening notes.
- **Lockfile committed** and used in CI (`npm ci`, `bun install --frozen-lockfile`,
  `pip install --require-hashes`). Without it every build can pull a different tree.
- **Install-time scripts:** new dependencies with `preinstall`/`postinstall` scripts run code on every
  developer machine and CI runner. Check new additions; consider `--ignore-scripts` with an allowlist.
- **Typosquats and lookalikes:** a new dependency whose name is one character off a popular package,
  very new, very few downloads, or a maintainer change right before a version bump. Check the
  registry page and the repository link.
- **Dependency confusion:** internal package names that could be published publicly; scope them
  (`@company/…`) and pin the registry per scope.
- Pinning: production deps pinned via lockfile; GitHub Actions pinned to a commit SHA (see `cicd.md`);
  Docker base images by digest for releases.
- Abandoned packages on security-relevant paths (auth, crypto, parsing, sanitising) are a risk worth noting.
- Vendored/copied code: note its origin and version so it can be updated.

## Proving it

- Secret: file and line (or commit hash) plus credential type; whether it looks live (format,
  environment name) without using it against the real service.
- Log leak: the exact log line produced by a local test request, with the secret part redacted.
- Dependency: advisory ID, installed version, fixed version, and the import/call site that makes it reachable.
