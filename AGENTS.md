# Tapjob contributor instructions

## Workflow

- Start development work with `upshot:upshot-start` and follow the selected Upshot
  skill. Keep plans in `docs/plans/` and list them in the canonical
  [planning index](docs/plans.md).
- Use Node.js 24 and npm 11 for the Upshot wrapper. The `scripts.upshot` entry in
  [package.json](package.json) is the sole command pin and uses a full commit SHA.
  Run `npm run upshot -- plans check` before pushing.
- Use pull requests and Conventional Commits for commit subjects and PR titles.
  Keep model and provider attribution out of commits, pull requests, reviews,
  and comments.
- Verify CI on the current PR head before handing it back. Merge requires the
  owner's explicit approval. Deployment requires separate authorization.

## Verification

CI validates the planning index on pull requests and pushes to `master`.
On pull requests it also checks titles, commit subjects, whitespace, and conflict markers.

The retired web app is on `snapshot/web-app-2026-12-23`, and the server still runs it.
Future Tapjob skills will live in this repository.

Keep personal data, live data, and credentials out of Git.
