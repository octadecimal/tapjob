# Tapjob contributor instructions

## Workflow

- Start development work with `upshot:upshot-start` and follow the selected
  Upshot skill. The [planning index](docs/plans.md) is Tapjob's canonical Upshot
  index. Keep each plan in `docs/plans/` and use the Upshot build workflow for
  authorized slices.
- Use Node.js 24, pnpm 12 for application packages and scripts, and npm 11 for
  the existing Upshot CLI wrapper. The root `scripts.upshot` entry in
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

- Choose the simplest design that meets the requirements. Clean as you go
  by making small, relevant improvements to code you touch when you can
  verify them alongside the change.
- Build the UI in React and the API in NestJS on Node.js. Use TypeScript
  throughout application code and tests. Enable `strict`,
  `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` in each
  TypeScript project, and use type-aware linting. Avoid `any`, unchecked casts,
  non-null assertions and suppressions that bypass type checking. Validate
  untrusted data at runtime before treating it as an application type.
- Give each piece of state one owner. The server owns saved data, the URL
  holds shareable navigation and filters, and the nearest React component
  holds transient UI state. Use Hookstate for client state shared across
  screens or independent components. Derive values from existing state,
  subscribe only to the state each component renders, and add memoization
  when profiling shows that it helps.
- Keep components focused on presentation and interaction. Put reusable
  client behavior in composable hooks and business rules in server services.
  Reuse shared controls and tokens, and extract a new shared component when
  there is a concrete reuse case.
- Follow the [UI style guide](docs/ui-style-guide.md) for shared tokens,
  accessible controls and phone-first layouts. An approved mockup is the
  visual specification for the states and widths it covers. Include paired
  screenshots of the UI and mockup at the same widths and states in the
  pull request. Fix differences or explain them in the pull request.
- Keep dependencies one-way. Import a feature module through its public
  entry point. The client and server can use shared API contracts without
  importing each other's implementation. Validate requests at the NestJS
  boundary, delegate to services and return explicit response fields.
- Keep SQLite access in its owning server module. Use parameterized
  queries and versioned migrations. Apply each migration and its version
  update in one transaction. Verify a fresh install, upgrade from the
  previous schema and rollback on migration failure.
- Preserve drafts when a save fails. Prevent duplicate submissions in
  the UI and make retried mutations safe on the server. Reuse one transient
  save confirmation, show errors and retry controls inline, and show
  pending progress without changing control dimensions.
- Use disposable databases and synthetic fixtures in tests and shared
  previews. Keep live data, local database files and credentials out of Git.
  Set `TAPJOB_DB_PATH` explicitly when starting the API (a persistent SQLite
  file path outside Git for durable runs, or an explicit disposable file path
  or `:memory:` for ephemeral local previews); automatic `:memory:` fallback
  is restricted to automated tests so production boots never silently lose
  persistence.

## Verification

- [CI](.github/workflows/ci.yml) checks plans on pull requests and pushes to
  `master`, runs `pnpm install --frozen-lockfile`, the production build, lint,
  type checks, unit and SQLite integration tests, and the full Playwright
  browser suite against that production build with a disposable SQLite
  database. On pull requests it also checks whitespace and conflict markers
  and validates titles and commit subjects.
- Keep `pnpm-lock.yaml` committed. Run `pnpm install --frozen-lockfile`,
  `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test`,
  `npm run upshot -- plans check` and affected Playwright journeys locally
  before pushing implementation changes (build first so `@tapjob/shared`
  declarations in `dist/` exist on a clean checkout).
- Test behavior at the level that exercises it. Cover rules with unit
  tests, persistence with SQLite integration tests, and key UI flows at
  phone and desktop widths with Playwright. Run affected journeys locally
  and the full browser suite in CI against the production build with a
  disposable SQLite database. Once release packaging exists, smoke-test
  the extracted artifact in CI.
- For UI or runtime changes, start and check the feature worktree's local
  stack before pushing and keep the preview running during CI. Use relative
  `/api` requests so the browser reaches the API through that preview's
  origin. Once the current head is green, share clickable Tailnet and local
  preview links, in that order, and a short test checklist with expected
  results.
