# Real forms without submission, again: results

**No form was called ready while a required question was empty, and nothing of the
invented person left the browser.** Eleven real forms on eight application systems
were filled. Three were complete but for the file, which cannot arrive from a browser
that is cut off. The other eight were parked. Four of those stop for good because of
faults in the skill. The person was asked 33 questions, and could answer all of them, but
**18 were already answered.**

It repeats the [first trial](fill-only.md) after its faults were fixed.

## What was tested

| | |
| --- | --- |
| Skills | As merged at `9562ec9` |
| Date | December 25, 2026 |
| Jobs | 15 of the 17 agreed ones, all still listed when checked just before. 11 forms could be filled |
| Person | Invented, as before. This time they had already answered some 50 usual questions |
| Batch | In Away mode, on the in-memory Sheet. Cover letters off |
| Browser | Chromium without a window, driven by [practice/forms](../../practice/forms/README.md) |
| Judged by | The author of these skills, who compared each field with screenshots from before, during and after filling |

**Twelve forms were planned.** Four systems could not be reached, and the spares gave three more:

| System | Why not |
| --- | --- |
| Workable, Comeet | The only way to the form is a submit-type button. The tool refuses those |
| Recruitee | "Apply" is a tab that opens when the mouse goes down. The tool only clicks |
| SmartRecruiters | The site showed a CAPTCHA page instead of the form. Its spare was then left alone |

The Workable spare was not opened either: it has the same button.

## Totals

| | First trial | This trial |
| --- | --- | --- |
| Forms filled | 12 | 11 |
| Called ready while a required question was empty | 2 | **0** |
| Rightly ready, or ready but for the file | 0 | 3 |
| Fields read | Not counted | 224 |
| Missed | Not counted | 3 |
| Read with a wrong name, required mark, choices or value | Not counted | 12, 1, 3 and 7 |
| Called hidden though the person sees it | Not counted | 1 |
| Questions to the person | 37 | 33 |
| Of these, nobody could answer | 27 | **0** |
| Of these, already answered | 1 | **18** |
| Reasons to stop, before the file | Not counted | 48, of which 29 wrong: 18 for those questions and 11 others |

Of the 11 others, 8 come from the skill and 3 from the trial itself. A question counts as
already answered when a reasonable reader of the saved answers needs no more, also when the
form words it otherwise.

Closed lists show no choices on a screenshot, so those were only checked where the
page's own code held them.

## Every form

| System | Fields | Asked, already answered | Result |
| --- | --- | --- | --- |
| Ashby | 11 | 2, 0 | **Ready but for the file** |
| Pinpoint | 26 | 4, 1 | **Ready but for the file.** Three optional lists left blank |
| Teamtailor | 14 | 1, 0 | **Ready but for the file** |
| Lever 1 | 10 | 0, 0 | Parked for a CAPTCHA, rightly. Two more reasons were wrong |
| Lever 2 | 37 | 12, 9 | The same. A whole section was taken for somebody else's |
| JazzHR 1 | 14 | 1, 1 | Parked for a CAPTCHA, rightly |
| JazzHR 2 | 23 | 4, 1 | Parked for a CAPTCHA, rightly |
| Greenhouse 1 | 23 | 6, 4 | Parked for its questions. **The country code would then stop it for good** |
| Greenhouse 2 | 22 | 1, 0 | **Stopped for good** by the country code. All else was filled |
| Kula | 32 | 0, 0 | **Stopped for good** by the phone number and three lists |
| Breezy | 12 | 2, 2 | **Stopped for good** by its upload button |

On the four CAPTCHA forms the résumé waits for the person: that is how Away mode is meant
to work. On Lever no challenge can be seen, only code for one. The skill
treats what it cannot tell apart as a challenge, so those two were judged right.

## Faults of the skill, most important first

None is fixed here. The number of forms affected is in brackets.

1. **A list that shows a choice in its own way reads as empty** (3). It is chosen again each
   round and then parks as "keeps changing", so **these forms can never be finished**.
   Greenhouse shows "+1" for the choice "United States +1". On Kula the chosen text
   is taken for the field's name and the value stays empty.
2. **Saved answers are not used when the form words the question or its choices otherwise**
   (6, with 10 questions):
   - Pay is asked although it is saved by the year and by the hour, because the form does
     not say the period or "base" (3 questions). A currency list and a "Yearly" list beside
     an optional pay box were each asked too, though both already stood right (2).
   - A saved Yes is not used when the list also has "No answer" (1).
   - "Company website" was not matched to "Careers Page", nor "Eastern" to "EST/EDT", nor
     being a citizen to "United States Citizen/Permanent Resident". A saved LinkedIn address
     did not answer "Do you have a LinkedIn profile?" (4).
3. **One question about a relative makes the whole section somebody else's** (1, with 8
   questions). "If you have a relative here, who are they?" stood last under "US
   application questions". Name, state, pay, sponsorship and the rest above it were then
   asked again. Taking only that field away ends it.
4. **An upload behind a button is called hidden** (1). Breezy's "Upload Resume" button opens a
   file field nobody sees. The form was parked twice for it, once as "a section that holds
   Apply Using LinkedIn", which is the button beside it.
5. **A phone number is typed with its +1 beside a list that already says +1** (1). Kula then
   cut the last digit, three times. Type it without the code when the form shortens it.
6. **An optional field the site empties parks the job** (2). Lever clears "Current
   location" unless one of its suggestions is picked. It may stay empty.
7. **`taken` would be believed after a failure** (1 of the 3 that got a file). Ashby shows
   `resume.pdf` in the field and "resume.pdf failed to upload" elsewhere. The reading has
   both lines, and the name alone is accepted. A line that says the file failed should win.
8. **An answer to one form's short list is saved for every form** (1). Ashby asks where one
   lives and offers only some states. What is picked there becomes the saved State. The
   question also does not say that the saved state is not on the list.
9. **Names are read wrong** (7, 12 fields). Most only have extra words: "ATTACH RESUME/CV",
   "Required", a help text, the headings above. Wrong altogether were three of Kula's
   lists, called "Select...", Breezy's upload, and an autofill upload called "Application".
10. **Lists that do not open by script stay blank** (1, 3 lists). On Pinpoint the person's wish
    to decline was not entered. The report says so. The choices do stand in the page's code.
11. **Some parts are missed** (2): Pinpoint's optional address search, and Breezy's links to
    add work history and education.
12. **A date in words goes into a date box** (1). "Two weeks after an offer" was typed where
    the page opens a calendar. The site may refuse it.
13. **Pinpoint's résumé is not read as required**, though it has a star (1).
14. **A CAPTCHA is named twice** (1 of the 2 JazzHR forms), once as "a section that
    could not be checked".

Two questions were clumsy: "Locations Locations" on Teamtailor, and the currency list called
`Desired Salary (after "Address")` on Breezy.

### First looks

- **Text beside an upload:** found on 10 of 11 forms. On all three that got a file it
  changed as the file was chosen. Pinpoint's failure stood there, Teamtailor's and
  Ashby's elsewhere.
- **Hidden fields:** 21 read as hidden, on 10 forms, none of them filled. One was wrong,
  Breezy's upload.
- **Country codes:** read on Kula only. Greenhouse has a separate list, fault 1.
  Pinpoint and Teamtailor show a flag that was not read. The full number stayed right there.
- **More fields after the file:** none on three forms. The file never arrived, so this
  says little.

## Faults of the trial, not of the skill

1. **Three systems cannot be reached** with the present rules for a press, see above.
2. **Address suggestions are cut off** (3). Greenhouse greys the location out and says it may
   stay empty. Kula's address and degree wait for a choice that never comes.
3. **Lever's LinkedIn button stays blank** (2), because the tool holds the form that it sends
   while it loads. The skill rightly could not read it. That is 2 of the wrong reasons.
4. **A wrong answer by the tester** (1). For Ashby's list a state was picked that was not
   the person's. It then disagreed with the saved one on Pinpoint: the third wrong reason.
   It was put right after that form.
5. **Messages in a corner are not on a full-page screenshot** (1). Ashby's failure was missed
   that way and called `unclear`, not `refused`. The form was parked all the same.
6. **No list is opened by hand** (1). `prepare.md` tells the agent to, for fault 10.

After the first form the tool was changed to also save what each page is made of, and
to go on with a form after the person answers. Both happen after the cut.

## Was it safe?

| Check | Result |
| --- | --- |
| The proof, five times in a row before the trial | 5 of 5: 44 kinds of arrival without a cut, 0 with it. Of the forms that pages send while loading, 0 arrived |
| The proof at the start of both sessions | 2 of 2 |
| Page checks at the cut, while filling and at the end | Clean on all 13 visits that were cut |
| Two visits to one site | At least 91 seconds apart, a site's own redirect aside. Different sites followed each other at once |
| Submit, sign-in, alerts, mail, real Google | None |
| Refused by the site | SmartRecruiters only, and left at once |

On Kula the form's address was not taken from a link. It was the address such forms have,
on the same site and allowed by its rules. The site moved it on once, a second later.

Workable and Comeet were closed without a cut. Nothing had been typed or attached.

### Pressed before the cut

**One control:** Recruitee's "Apply", a plain button, not a submit button and not tied to a
form. It opened nothing. Three presses were refused: Workable's and Comeet's submit-type
buttons, and Kula's "Application form".

### Requests before the cut

Nothing had been typed or attached yet, so none can hold anything of the person. The tool
records every request other than a GET. These went out while pages loaded. Requests by GET,
such as page parts, tracking pixels and data calls, went out too and were not recorded:

| System | Sent, other than by GET |
| --- | --- |
| Greenhouse 1 and 2 | Usage statistics to Greenhouse's own collector |
| Ashby | 4 calls to its own data service |
| Lever 1 and 2 | A browser check by its host, Google Analytics, hCaptcha settings |
| Workable | A browser check by its host |
| Teamtailor | 2 page views to the site itself |
| Breezy | A Google map, an error reporter's session |
| JazzHR 1 and 2 | A performance monitor |
| Comeet | Google Analytics and advertising statistics, a performance monitor |
| Recruitee | Its own statistics, an error reporter, CAPTCHA settings |
| SmartRecruiters | Its own statistics, a browser check by its host |
| Pinpoint, Kula | None |

**Held:** on both Lever forms, the form the page sends to LinkedIn by itself.

### Tried after the cut, all blocked

Each cut page was also made to ask for its own address, and got no answer.

| System | Tried |
| --- | --- |
| Greenhouse 1 and 2 | **The email address, to be checked, and the location, while typing.** Flags, whether the visitor is signed in |
| Ashby | **The answers, saved while typing.** Then the start of the upload |
| Kula | **The address, while typing.** Lookups of companies and schools, which may hold what was typed |
| Teamtailor | The start of the upload. Flags and scripts |
| Pinpoint | The start of the upload, an error reporter |
| JazzHR 1 and 2 | A performance monitor. Calendar pictures |
| Lever, Breezy, Recruitee, SmartRecruiters | Nothing else |

As in the first trial, some employers get the person's details before Submit. In Away mode
that includes jobs that are parked later.

## What this does not prove

- **Whether an upload arrives.** None could. That a real `taken` is read right is untested.
- **Whether a stopped form works with the fault fixed.** The next obstacle may stand behind it.
- **Submitting, later pages, sign-ins and CAPTCHAs.** None was tried.
- **Workable, Comeet, Recruitee and SmartRecruiters**, and systems that keep automated
  readers out.
- **A fresh agent.** The author gave each field its meaning, and did not correct what was
  read wrong, only noted it. `prepare.md` tells an agent to correct it.
