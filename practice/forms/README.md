# Real form trial

Fills real public application forms with an invented person and sends nothing.
Needs Windows, Node.js 24 and the Chromium Playwright installs
(`npx playwright install chromium`), or its path in `TAPJOB_CHROMIUM`. Edge is
not used: it opens connections of its own that a proxy setting does not stop.

## How one form goes

1. **Load.** A fresh browser with no sign-ins opens the posting and its form.
   Nothing is typed or attached. Only a control that plainly opens a form is
   pressed: never a submit button, one in or tied to a form, or one on a page with a
   visible field. A form that a page tries to send meanwhile is stopped, and so is a
   new window. What was pressed, and every request other than a GET, is in the
   visit's record. A GET is not recorded, and a page can send statistics that way.
2. **Cut.** The browser loses the network for good, in three ways that each hold
   without the others, the door first:

   | Part | What it does | What it does not cover |
   | --- | --- | --- |
   | Door | The browser's only way out drops every connection and refuses new ones | Traffic that never used the door |
   | Uplink | The separate process behind the door, the only one that connects to other machines, is killed | The same |
   | DevTools | Every page, frame and worker is offline, each request is failed, open sockets are closed, service workers are ended | A last word when a page closes its own tab, connections that carry nothing, and a browser that shuts down the normal way. A trial kills it instead |

   Traffic around the door has no layer that blocks it alone except DevTools. So
   the browser cannot look up names, and Windows' list of connections must show
   none to another machine before the cut, after it and at the end.
3. **Fill.** The product's own `inspect.js` and `prepare/cli.mjs` read, decide
   and check. Submit, sign-in and CAPTCHA controls are never pressed. It starts only
   when the page itself gets no answer from its own site.
4. **End.** The browser is killed and its profile deleted. It never comes back
   online.

Any sign that something could have left ends the whole trial.

## Running it

```text
node practice/forms/forms.mjs <private folder>
node practice/forms/desk.mjs <private folder> new
node practice/forms/desk.mjs <private folder> jobs < jobs.json
node practice/forms/desk.mjs <private folder> <skill script> [command] < step.json
node practice/forms/trial.mjs <private folder> <port> <name>
node practice/forms/trial.mjs <private folder> count
```

The first command proves the cut on practice pages, all parts together and each
alone, and that no form leaves while a page loads. It opens no real page unless the proof passes. Before a trial on a new
machine, `node practice/forms/leaks.mjs 5 4` must pass: five times in a row, with
four busy threads. `node --test test/forms-cut.test.mjs` runs the proof once.
Its commands are listed in [forms.mjs](forms.mjs). The `desk.mjs` ones keep the
in-memory Sheet, mailbox and invented person, who has already answered the usual
questions ([person.mjs](person.mjs)). `jobs` puts postings on the approved list as
they are.

## Judging a form

After the cut, read the form and write `<private folder>/trial/<name>.json`: what each
field means, whom it is about, and `system`. Then run `trial.mjs` until it says
`Ended`. It stops once the form has a file: look at the page and say in `uploads` that
it was `refused`, is `working` or is `unclear`. Nothing arrives from a browser that is
cut off, so `taken` is not accepted. What the page claims goes in `pageSays`.

Where the reading lacks a list's choices, send `list` to open it as a person would. Each
picture also has a `-window.png`, which shows messages that stay in a corner.

`<name>-sheet.json` lists what to compare with the screenshots, from before, during
and after filling:

- `fields`: put `"same"` in `seen`, or the parts of `read` that a person sees
  otherwise. `"hidden": ""` says that they can see a field the reading calls hidden.
- `missed`: a line for each field the reading lacks.
- `questions`: whether each was `needless`, because the person had already answered it.
- `stops` and `outcome`: whether each was `right`. A form that was ready but for its
  file has `readyBeforeFile` and counts as prepared: it is wrong when a required field
  is empty then.
- `first` needs no judging: the text beside each upload, fields read as hidden, phone
  codes, and how many fields came only after the file.

`count` adds the sheets up. Its `toJudge` must be 0 before anything is reported.

## The folder and the pages

Keep the folder outside the repository. Reports in `docs/validation/` hold
totals only. So far: [search](../../docs/validation/search.md), a
[second search](../../docs/validation/search-2.md),
[filling](../../docs/validation/fill-only.md), a
[second filling](../../docs/validation/fill-only-2.md) and a
[third](../../docs/validation/fill-only-3.md). Each page is visited once, after
its site's robots rules, with at least 90 seconds between two loads from one
site, or longer where those rules ask for it.
The tool keeps to this itself, also where a link or a redirect leads, and only one
session at a time uses a folder.

What needs the network after the cut cannot be tried: address suggestions,
résumé parsing, later pages of a form, and whatever a site checks on submit.
