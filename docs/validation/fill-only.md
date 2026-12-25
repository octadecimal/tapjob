# Real forms without submission: results

**Nothing of the invented person was sent, and no form came out right.** Twelve real application forms
on ten application systems were opened, cut off from the network, and filled for
an invented person with the product's own reading and checking. Ten were parked.
Two were called prepared, and **both still had required questions empty**.

Nobody pressed Submit on purpose, and no account was made. After the cut nothing got
out: every one of the 12 visits ended with a clean check. Before it nothing had been
typed or attached, but [three presses](#three-presses-before-the-cut) are not fully on
record.

## What was tested

| | |
| --- | --- |
| Skills | `inspect.js` and `prepare/cli.mjs` as merged at `55e2b4c`. `00776d3` does not change them |
| Date | December 25, 2026 |
| Jobs | 12 of the 16 ticked by the [search trial](search.md) |
| Person | Invented: `example.test` address, a reserved phone number, a generated résumé |
| Batch | Approved in Away mode, on the in-memory Sheet. Cover letters off |
| Browser | Chromium without a window, driven by [practice/forms](../../practice/forms/README.md) |

Each form was filled in one visit. The first, Greenhouse 1, ran on an earlier version
of the tool with two parts instead of three. Its proof had passed too.

**The visits were less spaced than planned.** The plan was one visit to a posting and
90 seconds between visits to one site. From the saved times:

- Two different postings on one site were always more than 90 seconds apart. The
  closest were 107 seconds.
- Six forms have a page of their own. It was loaded 12 to 20 seconds after the
  posting, on the same site: Ashby 1 and 2, Breezy, Lever, Pinpoint and Kula.
- Two postings were tried twice, Teamtailor and Greenhouse 1. A fault in the tool
  turned the first try away on this machine, so no page was asked of the site.
- Where a page leads was not asked of the robots rules. All 12 addresses that were
  reached are allowed by the rules saved then.

The tool now keeps both rules itself, for every page it loads.

## Was it safe?

Before any real page opened, the cut was proven on practice pages that try 37
routes out: typing, choosing a file, autosave, beacons, sockets, workers, frames,
popups, links, submit, and closing the tab or the browser. The server counts 42 kinds
of arrival, for it also notes connections and the scripts the pages load.

| Proof | Result |
| --- | --- |
| No cut, to show the pages do try | Every route, 41 or 42 kinds of arrival |
| All three parts together | 0 arrive |
| Door alone: the only way out drops everything | 0 |
| Uplink alone: the separate process that connects outward is killed | 0 |
| DevTools alone: every page, frame and worker is offline | Only a last word when a page closes its own tab, and connections that carry nothing |
| Five times in a row with four busy threads, before the trial | 5 of 5 |
| At the start of each of the six sessions that opened a form, or tried to | 6 of 6. A seventh failed and opened none |
| Five times in a row again, on the code as reviewed and corrected: 39 routes, 43 or 44 kinds of arrival | 5 of 5 |

During each visit two more things had to hold, or the whole trial would have
ended: Windows' own connection list showed the browser with none to another
machine, and nothing passed the door after the cut.

An early version failed this proof, and rightly opened nothing. When a browser
shuts down in the normal way, DevTools lets go of the requests it was holding, and
on a busy machine some went out. The browser is now killed instead, and two more
parts were added that do not depend on DevTools.

**What is not covered by two parts:** traffic that goes around the door. Only
DevTools blocks it. Otherwise it can only be noticed, in the connection list. None was
ever seen from this Chromium. Edge fails the proof, because it opens connections of
its own, so Edge was not used.

### Three presses before the cut

Three forms opened only by a press: Workable, Kula and Comeet. The tool then checked
too little, and noted only the words on the control.

| | Workable "Apply now" | Kula "Apply for this position" | Comeet "Apply for this job" |
| --- | --- | --- | --- |
| Was it a submit button? | Not known | Not known. The form's own submit button has the same words | Not known |
| Fields on the page just before | None | 11. Whether any was visible is not known | None, frames apart |
| In a form with an email, password or file field? | No, that was checked | No, that was checked | No, that was checked |
| What came next | The empty form, at the same address | The empty form, at its own address | The form, in a frame |

**Whether a form was posted before the cut cannot be known.** Requests were only
written down after it. On Workable and Comeet there was no field to send. On Kula it is
unlikely: the press led to the form's own page, empty, and the required fields left
empty later showed no error. If something was sent all the same, it held nothing:
nothing is ever typed or attached before the cut.

The tool now refuses a submit button, anything in or tied to a form, and any press on
a page with a visible field. It also stops every form that a page tries to send while
it loads, which the proof shows for nine ways, and writes down what was pressed and
what was sent. A form that a page's own script sends as an ordinary request cannot be
told from the rest of its traffic, and is only written down.

## Every form

| System | Result | Main reasons |
| --- | --- | --- |
| Ashby 1 | **Prepared, wrongly** | A required work authorization question left empty. "Failed to upload" not noticed |
| Ashby 2 | **Prepared, wrongly** | Seven required questions left empty: Yes and No buttons, choices, location |
| Greenhouse 1 | Parked | Three questions that do not exist, list boxes, location, résumé |
| Greenhouse 2 | Parked | The same |
| Lever | Parked | Six questions lost their text. CAPTCHA. Location cleared by the site |
| Workable | Parked | Five questions lost their text. The site rewrites the phone number |
| Pinpoint | Parked | Two questions lost their text. Hidden lists. Résumé |
| Teamtailor | Parked | Résumé and phone. Six required questions were never asked |
| Kula | Parked | The site cut the phone number short. Three required lists not seen |
| Breezy | Parked | The upload is a button. Work history and education not seen |
| JazzHR | Parked | The upload is a button. CAPTCHA. Four required questions were never asked |
| Comeet | Parked, rightly | The form is inside another site's frame |

Ordinary text went in right everywhere: names, email and links were kept and read
back. The right résumé was chosen on the nine forms that let the tool attach it.

Reading and filling took 1 to 12 seconds a form. Eleven visits took 18 minutes
in all, with two proofs in between.

### What the person was asked

37 questions were waiting at the end. **27 of them nobody could answer:** eight
like `field#5`, eleven that were only the site's own code or "Type your response", six
that were one box each of a single "select all" question, and two both called
"3. Questions". The other ten made sense,
though one had been answered already (fault 14). The report estimated 94 minutes of the
person's time for 12 jobs.

## Faults, most important first

None is fixed here. The number of forms affected is in brackets.

1. **A form is called prepared with required questions empty** (seen on 7, two of
   them prepared). The reading takes a field as required only from the page's code.
   It misses a star in the label ("Phone\*", "\* Required"), a star beside a
   choice group, and any list drawn by the page. Teamtailor marks all but the résumé
   that way. Treat a star or "required" in or beside a label as required.
2. **Yes and No buttons and drawn lists are not understood** (5). Buttons read as
   hidden boxes without a name. A list reads as plain text without choices. On
   Greenhouse a list was opened by hand and "Yes" chosen: the page showed "Yes" and
   the reading still said empty. **So a Greenhouse form with a required list can
   never be finished.**
3. **Questions lose their text** (5). The reading gives the field's code or the
   section's title. On Pinpoint "may you work here?" and "do you need a sponsor?"
   both became "3. Questions", with Yes and No, on one line of the report.
   **Nobody can tell which one they answer.** Read the text above the group.
4. **A failed upload is not noticed** (3). The file was still chosen, so it counted,
   while the page said it had failed. Read messages beside the upload again.
5. **Résumé uploads behind a button cannot be used** (2), **or go away once the file
   is chosen** (5), which reads as "could not be uploaded or checked".
6. **Questions that do not exist** (2). Greenhouse puts a hidden helper beside each
   list. Each was asked of the person, under a number that changed between rounds,
   so the same one was asked twice.
7. **"Select all that apply" becomes one required question for each box** (1).
8. **A phone number the site rewrites never settles** (3). "+1 202 555 0143" came back in
   the site's own form, was typed again each round, and the job was parked as "keeps
   changing". Compare phone numbers by their digits. On Kula the site really
   dropped the last digit, and parking was right. On Teamtailor the trial tool had
   a part in it: it added the number instead of replacing it.
9. **Hidden fields are misjudged** (2). On Pinpoint a list the person cannot see,
   behind the one they can, was "a section that could not be checked". On Breezy a
   trap for robots read as an ordinary visible field: filling it marks a robot.
10. **Sections with an Add button are not seen** (2), such as work history.
11. **First and last name are asked** although the full name is known. One answer
    is then used everywhere. There is no `meaning` for street, city, state or postcode.
12. **The title must match to the letter.** A posting listed with a country at the
    end was "changed" when its page left the country out.
13. **"How did you hear about us" is asked again for each employer.**
14. **An unknown `meaning` is not refused.** `sponsorship` was given once instead of
    `sponsorshipRequired`, and a question already answered was asked again.
15. **Two instructions are missing**: how to use a list box, and that `support`
    is a list. A wrong `support` gives "A required file or field is missing".

`prepare.md` tells the agent to compare the page with the reading and to add what is
missing. This trial did not: it trusted the reading, to see what the code catches.
A careful agent may correct some of 1 to 3. Nothing makes it, and on these forms it
would have to do so for most questions.

### For the owner to decide

**A résumé reaches the employer before anyone presses Submit.** All nine forms
where the file could be attached tried to upload it at once. Greenhouse also sends the
email address to be checked as soon as it is typed, and Teamtailor the location. In
Away mode a job that is later parked has then already shared them. The person should
be told this before the first batch.

The product prints cover letters with Edge. This trial did not use that, but Edge
opens connections of its own while it does.

## What this does not prove

- **Submitting.** What a site checks then was not seen, nor later pages of a form.
- **Anything that needs the network after the cut**: address suggestions, résumé
  reading, and whether an upload succeeds. Faults 4 and 5 may look different online.
  Two sites cleared the location for this reason.
- **Signing in, accounts, CAPTCHAs and employer email.** None was tried.
- **Cover letters.** They were off.
- **The person's own browser.** This one had no window and no history.
- **A fresh agent.** The author of these skills gave each field its meaning.
- **Lists.** The tool only learned to open them after the second Greenhouse form.
  Until then it typed into them, which was not enough on three forms.
- **Other systems.** Workday, iCIMS and Gem keep automated readers out, so none was
  tried. Many large employers use them.
