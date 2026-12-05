# EEGFaktura Sync - release candidate

This is a deployable, GitHub-ready Docker integration with a safe preview default, API read access, metering XLSX conversion, member reconciliation, and an import endpoint guarded by explicit safety checks. It is NOT certified for billing or production writes. The missing generation residual and QOV mapping, timezone/DST semantics, member upserts and multipart write schema cannot be honestly certified from the supplied evidence.

## Deployment
- Keep existing `.env` and `config.json` private; do not upload personal XLSX files to GitHub.
- Upload source files to the repository root, pull, build and run `docker compose run --rm eegfaktura-sync`.
- Keep `mode: preview` until the billing-specific validations and live integration tests are complete.
- Never set `verified*` flags without independently verifying their respective conditions.

## Checks
- `node --check sync.mjs`
- `node --test tests/*.test.mjs`
- Test live preview and compare row counts, quality, generation, timestamps and reconciled members before writing.
