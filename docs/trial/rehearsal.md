# Local rehearsal

The rehearsal runs the Iteration 1 journey on one production build with
simulated external clients. A pass shows that the harness and the build behave
as listed here. It shows nothing about ChatGPT, Gmail, Google sign-in, a phone
or a real employer, and it does not satisfy the
[connected acceptance check](../plans/iteration-1.md#connected-acceptance-check).

## Run it

After `pnpm install --frozen-lockfile` and `pnpm build`:

```text
pnpm exec playwright test rehearsal   # the journey at 320px and 1280px
pnpm rehearsal up                     # a stack that stays up between steps
pnpm rehearsal status
pnpm rehearsal stop-api               # controlled downtime
pnpm rehearsal restart                # restarts Tapjob; the receiver stays up
pnpm rehearsal down                   # stops both and deletes all trial data
```

CI runs the journey in the browser suite. Each run prints
`rehearsal-evidence.json` and attaches it to the Playwright result.

`up` prints the addresses and a new directory directly inside the system temp
directory. It holds the SQLite database, the receiver token (`state.json`),
process logs, the server read trace and `synthetic-resume.pdf`. These files are
owner-only on Linux; on Windows they rely on the user's temp permissions. `down`
deletes the directory once both processes have exited. `up` and the tests choose
free loopback ports, and a restart reuses the same ports. `status` checks the
API and the receiver separately; `restart` restarts only the API.

### Pointer and recovery

The CLI records the current stack in `~/.tapjob-rehearsal-current`, so each
machine account has its own. Set `TAPJOB_REHEARSAL_POINTER` to another file to
run a second, separate stack.

- A pointer to a directory that is gone or unreadable is dropped. Nothing is
  stopped or deleted.
- `pnpm rehearsal adopt <dir>` records a running stack again from the directory
  `up` printed.
- Each command ends a process only through its stop file, because it did not
  start that process. If a recorded PID stays alive, `stop-api` and `down` keep
  the state and say why. End that process yourself if it is the rehearsal one.
  If the PID now belongs to another program, run `pnpm rehearsal forget`, then
  delete the directory.

## Endpoints

| Purpose | Address | Exposure |
| --- | --- | --- |
| Web app and sign-in | `<tapjob>/`, `/signin`, `/invite/<token>`, `/api/auth/*` | Loopback |
| Web API | `<tapjob>/api/*` | Loopback, web session and CSRF |
| Remote MCP | `<tapjob>/mcp` | Loopback, bearer grant |
| OAuth and metadata | `<tapjob>/oauth/{authorize,token,revoke}`, `/.well-known/oauth-*` | Loopback |
| Controlled opening and form | `<receiver>/jobs/northgate-receiving-clerk` (and `/apply`) | Loopback |
| Receiver control and evidence | `<channel>/channel/*` | Private; loopback only, bearer token |

## Test-only configuration

`e2e/rehearsal/stack.ts` sets all of it and drops inherited `TAPJOB_*`,
`RECEIVER_*`, `GOOGLE_*` and `NODE_OPTIONS` variables.

- `TAPJOB_AUTH_PROVIDER=fake` with `TAPJOB_ALLOW_FAKE_AUTH=true`, and the
  fictional operator Dana Whitfield.
- `TAPJOB_DB_PATH` in the temporary directory.
- `TAPJOB_RECEIVER_*` and `RECEIVER_*` with a new random token for each stack.
- `--import e2e/rehearsal/server-trace.ts` with
  `TAPJOB_REHEARSAL_TRACE_FILE`. It records, inside the API process, each MCP
  call and dashboard read with the current record IDs and revisions returned,
  and none for a tool error. It stores credentials only as SHA-256 digests. A
  trace failure is logged and leaves the API running. The application code is
  unchanged.

The stack accepts loopback connections only, and the fake sign-in provider must
never be shared over a tailnet or the internet. A connected trial needs a
separately approved configuration with real Google sign-in and HTTPS; this
stack must not be exposed for it.

## Simulated substitutions

| Real journey | Rehearsal |
| --- | --- |
| Google sign-in | Loopback fake provider with fictional identities |
| ChatGPT and its connector | `e2e/rehearsal/external-client.ts`: the pre-registered `tapjob-local-synthetic` client, OAuth consent in the browser, JSON-RPC to `/mcp` |
| ChatGPT browsing and attaching the PDF | Playwright fills the controlled form and attaches the fixture bytes |
| Gmail message | An object holding only the application reference, receipt kind and time |
| Employer | The isolated controlled receiver |
| Phone | Chromium at 320×667, and 1280×800 |
| Passage of time | Expiry columns of the disposable database set to the past |
| Profile setup screens | Saved through the profile API (the screens have their own journey) |

## Steps and expected evidence

| Step | Expected evidence |
| --- | --- |
| Invitation and sign-in | A one-time invitation admits the participant to an empty Home. |
| Protected tools | `/mcp` without a token and the channel without its token return 401. No tool completes a simulation. A write before reading guidance is refused. |
| Controlled opening | The tool saves one record. The web review fixes a one-job snapshot that the tool reads back. |
| Form flow | The attempt pauses for the Saturday answer, shows in Needs You and resumes on the web. The receiver confirms the fields and the exact PDF bytes. |
| Exact review and completion | A receipt before completion and a bearer call to the web completion route are refused. The web shows the received fields, then completes once; reload offers no second completion. |
| Downtime | With Tapjob stopped, the tool call fails and Home reports that it cannot load. After restart the kept alert is recorded once; a repeat returns `already_tracked`. |
| Server restart | A new browser returns from sign-in to the protected application link. A new grant, Home and the detail page agree with the pre-restart ID, revision, status and events. |
| Server reads | After the restart, and again after reconnection, trace lines written during that comparison hold an MCP read with the new grant and a web read with the new browser session, both of the record at that revision, mapped by the database to the same owner. |
| Expiry | Expired tool grants and web sessions return 401. After signing in and authorizing again, the same comparison holds. |
| Second identity | Empty Home and tool state, 404 for the record, snapshot and attempt, and refused tool calls. The owner's record is unchanged. |
| Screens | Every participant screen renders from the build without horizontal overflow. Admin, invitation, sign-in and consent are used in the steps above. `/start` redirects to the saved setup step, or to `/profile` when setup is complete. |

## Limits

Not covered here: receiver downtime and notification delivery. Form attempt
expiry and refresh-token rotation are left to the API integration tests.
External behavior stays unproved until the separately approved connected trial.
