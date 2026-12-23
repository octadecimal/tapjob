# Tapjob contributor instructions

## Workflow

- Start development work with `upshot:upshot-start` and follow the selected
  Upshot skill. The [planning index](docs/plans.md) is Tapjob's canonical Upshot
  index and is intentionally empty until the first plan lands. Keep each plan
  in `docs/plans/` and use the Upshot build workflow for authorized slices.
- Use Node.js 24 and npm 11. The root `scripts.upshot` entry in
  [package.json](package.json) is the sole Upshot command pin and uses a full
  commit SHA. Run `npm run upshot -- plans check` before pushing, and use the
  same script with `plans status` or `plans ready` to inspect work.
- Changes go through pull requests. Use Conventional Commits for commit
  subjects and PR titles. Keep model and provider attribution out of commits,
  pull requests, reviews and comments. Verify CI on the current PR head
  before handing it back. Merge requires the owner's explicit approval of
  the revision after hands-on testing for UI or runtime changes, or review
  for all other changes. Deployment requires separate authorization.

## Application code

- Build the UI in React and the API in NestJS on Node.js. Use TypeScript
  throughout application code and tests. Enable `strict`,
  `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` in each
  TypeScript project, and use type-aware linting. Avoid `any`, unchecked casts,
  non-null assertions and suppressions that bypass type checking. Validate
  untrusted data at runtime before treating it as an application type.
- Keep state near the React components that use it. Follow the
  [UI style guide](docs/ui-style-guide.md) for shared tokens, accessible
  controls and phone-first layouts. An approved mockup is the visual
  specification for the states and widths it covers. Compare the UI against
  it at those states and widths before review.
- Keep NestJS controllers focused on HTTP handling and delegate business
  logic to services. Keep SQLite access on the server and within the owning
  module. Use parameterized queries and versioned migrations. Test schema
  changes against both a new database and a database at the previous schema.
- Use disposable databases and synthetic fixtures in tests and shared
  previews. Keep live data, local database files and credentials out of Git.

## Verification

- [CI](.github/workflows/ci.yml) checks plans on pull requests and pushes to
  `master` and validates pull request titles and commit subjects.
- When adding the app scaffold, commit the npm lockfile and wire `npm ci`,
  lint, type checks, unit tests and the production build into CI. Run the
  same fast checks locally before pushing implementation changes.
- When adding browser flows, run the affected Playwright journeys locally
  and run the full suite in CI against the production build with a disposable
  SQLite database. Add SQLite integration coverage for persistence as those
  features land.
- For UI or runtime changes, start and check the feature worktree's local
  stack before pushing and keep the preview running during CI. Once the
  current head is green, share clickable Tailnet and local preview links,
  in that order, and a short test checklist with expected results.
