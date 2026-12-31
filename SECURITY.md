# Security

## Report a vulnerability

Report a vulnerability privately through GitHub: open the repository's Security tab and click "Report a vulnerability". The report is visible only to the maintainers. Do not open a public issue for a vulnerability.

In scope: the Rust reader and verifier (`src/`), the checker page at https://fs.abx.thebenmeadows.com/ (`site/`), the from-chain viewer (`view/`) and the archive verifiers (`archive/verifiers/`).

## Checks that run

- **tests** (`.github/workflows/ci.yml`, every push and pull request): the Rust build and tests with `--locked`, the light-client, proof, rollup, EVM, verdict, bundle and fallback tests, each with its mutant run, the archive vectors against all three verifiers, and the type check of `site/`.
- **watch** (`.github/workflows/watch.yml`, daily): fork schedule, age of the shipped block roots, and a live proof of a project's root.
- **scorecard** (`.github/workflows/scorecard.yml`, weekly and on push to main): the OpenSSF Scorecard checks, with results on the Security tab.
- **CodeQL** code scanning, turned on in the repository settings.
- **Dependabot** (`.github/dependabot.yml`): weekly update pull requests for `Cargo.lock`, `tools/type-check/package-lock.json` and the actions, 7 days after each release.

Dependabot does not raise alerts for advisories that exist only in the RustSec database. `Cargo.lock` is checked against RustSec with osv-scanner; it was last checked on 2026-12-31 and had no known advisories.

## Known, accepted risks

None at present.
