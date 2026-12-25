# Real form trial

Fills real public application forms with an invented person and sends nothing.
Needs Windows, Node.js 24 and the Chromium Playwright installs
(`npx playwright install chromium`), or its path in `TAPJOB_CHROMIUM`. Edge is
not used: it opens connections of its own that a proxy setting does not stop.

## How one form goes

1. **Load.** A fresh browser with no sign-ins opens the posting and its form.
   Nothing is typed or attached. Only a control that plainly opens a form is
   pressed.
2. **Cut.** The browser loses the network for good, in two ways that do not
   depend on each other: every page, frame and worker is taken offline and its
   requests are failed, and the local proxy that was its only way out closes.
   Windows must then show no connection to another machine.
3. **Fill.** The product's own `inspect.js` and `prepare/cli.mjs` read, decide
   and check. Submit, sign-in and CAPTCHA controls are never pressed.
4. **End.** The browser is killed and its profile deleted. It never comes back
   online.

Any sign that something could have left ends the whole trial.

## Running it

```text
node practice/forms/forms.mjs <private folder>
node practice/forms/desk.mjs <private folder> new
node practice/forms/desk.mjs <private folder> <skill script> [command] < step.json
```

The first command proves the cut on practice pages (about a minute), and opens
no real page unless the proof passes. `node --test test/forms-cut.test.mjs`
runs the same proof. Its commands are listed in [forms.mjs](forms.mjs). The
second and third keep the in-memory Sheet, mailbox and invented person.

Keep the folder outside the repository. Reports in `docs/validation/` hold
totals only. Each posting is visited once, after its site's robots rules, with
at least 90 seconds between visits to one site.

What needs the network after the cut cannot be tried: address suggestions,
résumé parsing, later pages of a form, and whatever a site checks on submit.
