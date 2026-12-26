# Real forms without submission, third trial: results

**No form was called ready while a required question was empty, and nothing of the
invented person left the browser.** Eleven real forms on ten application systems were
filled. Three were complete but for the file, which cannot arrive from a browser that is
cut off. Five wait for something only a person can do, three of them for a CAPTCHA. One
stops because the cut takes its address suggestions away. **Two stop for good because of
faults in the skill**, both in lists. The person was asked 38 questions, of which 5 were
already answered.

It repeats the [second trial](fill-only-2.md) after its faults were fixed. The two lists
have since been fixed too, and [two more forms](#after-the-trial-the-two-lists-fixed)
were then complete but for the file.

## What was tested

| | |
| --- | --- |
| Skills | As merged at `1859e7e` |
| Date | December 25, 2026 |
| Jobs | 13 public postings not used before. 11 forms could be filled |
| Person | Invented, as before. They had answered the usual questions, and what they answered on one form was kept for the next |
| Batch | In Away mode, on the in-memory Sheet. Cover letters off |
| Browser | Chromium without a window, driven by [practice/forms](../../practice/forms/README.md) |
| Judged by | The author of these skills, who compared each field with screenshots from before, during and after filling |

**Thirteen forms were planned.** Workable and Recruitee were reached for the first
time, by the address of the form itself. Workable's posting links to it. Recruitee's is the
one such forms have, on the same site and allowed by its rules. Two could not be reached:

| System | Why not |
| --- | --- |
| SmartRecruiters | The site showed a CAPTCHA page instead of the form. It was left at once |
| Comeet | The only way to the form is a submit-type button. The tool refuses those |

## Totals

| | First trial | Second trial | This trial |
| --- | --- | --- | --- |
| Forms filled | 12 | 11 | 11 |
| Called ready while a required question was empty | 2 | 0 | **0** |
| Rightly ready, or ready but for the file | 0 | 3 | 3 |
| Stopped for good by a fault of the skill | Not counted | 4 | **2** |
| Fields read | Not counted | 224 | 220 |
| Missed | Not counted | 3 | 2 |
| Read with a wrong name, required mark, choices or value | Not counted | 12, 1, 3 and 7 | 9, 0, 4 and **0** |
| Called hidden though the person sees it | Not counted | 1 | 0 |
| Questions to the person | 37 | 33 | 38 |
| Of these, nobody could answer as worded | 27 | 0 | **3**, all on Workable |
| Of these, already answered | 1 | 18 | **5** |
| Reasons to stop, before the file | Not counted | 48, of which 29 wrong | 43, of which 9 wrong |

Of the 9 wrong reasons, 5 come from the skill and 4 from the trial itself. About 150 values
were entered. Apart from those the two faults kept back, each stood on the page as it was meant.
Six were taken from a saved answer in other words, all rightly, and the report
said so for each.

Seven of the 9 wrong names and 2 of the 4 wrong lists of choices are on the Workable form alone.

## Every form

| System | Fields | Asked, already answered | Result |
| --- | --- | --- | --- |
| Greenhouse 1 | 23 | 5, 0 | **Ready but for the file.** The country code is right now |
| Greenhouse 2 | 23 | 5, 0 | **Ready but for the file.** Lists that take several, and pay bands, are right too |
| Ashby | 11 | 0, 0 | **Ready but for the file.** Its failure was read |
| Lever | 37 | 5, 2 | Waits for a CAPTCHA, rightly. All values right, four of them from answers in other words |
| JazzHR | 14 | 2, 0 | Waits for a CAPTCHA, and for a box that claims a finished video interview, rightly |
| Recruitee | 9 | 3, 0 | Waits for a CAPTCHA, rightly. All else is filled |
| Breezy | 8 | 0, 0 | Waits for the person: work history and education are required and are theirs to add |
| Teamtailor | 22 | 1, 0 | Waits for the person: a cover letter is required and was not permitted |
| Kula | 21 | 4, 0 | All values right, the phone number and lists included. **Stops at the address**, which wants one of its cut-off suggestions |
| Pinpoint | 32 | 5, 1 | **Stopped for good** by two required lists |
| Workable | 20 | 8, 2 | **Stopped for good** by two required lists and two values |

On Lever and Recruitee no challenge can be seen, only code for one. As before, stopping
there was judged right. On the forms that wait for the person the résumé waits too.

## Faults of the skill, most important first

The number of forms affected is in brackets. 1 to 4 are fixed in #60,
[see below](#after-the-trial-the-two-lists-fixed). 7, 8 and 9 are fixed there too, and the
second half of 6, but only tried on invented layouts and on what this trial saved. 5, 10 and
11 are not fixed.

1. **A list whose choices carry no mark is read as empty** (1, 2 lists). Pinpoint's lists
   that take several name the part that holds the choices, but do not say what a choice is. They were
   asked without choices, could not be set, and parked as "keeps changing".
2. **Text inside a picture is taken for the question** (1, 2 lists). Workable's icons carry
   "SVGs not supported by this browser." for browsers without pictures. Both lists were called that. The
   person cannot know what is asked, and the same list was asked twice as
   its name changed.
3. **Choices stand twice, and a slow list stays open** (1). Workable names one list in two
   ways, so each choice was counted twice and none was "the one option". Its first list closed
   too slowly, so the second was not read.
4. **3,750 is taken for another value than 3750** (1). The site adds the comma. The skill
   entered it again until it parked as "keeps changing".
5. **An aside turns a question round** (1). Lever asks about sponsorship and adds, in
   brackets, what residents "will not" get. That "not" kept the saved No from
   being used.
6. **Some questions were asked although the answer follows** (2). A background check and a drug screen were both
   saved, but one question asks for both. A copy of an agreement was asked for "if yes",
   after a No.
7. **A saved answer used by its meaning is not in the report** (4). "Years of relevant
   experience" was filled with the saved years of support. A yes about languages came the
   same way. The report shows only answers matched by their words, so the person cannot
   see and correct these.
8. **Nothing is said about optional questions left blank** (3), five in all.
9. **A required field the site switches off is not mentioned** (2). Greenhouse greys its
   location out when suggestions do not load.
10. **Some parts are missed** (3): Pinpoint's optional address search, the +1 list beside Workable's
    phone number, which was right all the same, and Kula's optional buttons to add education and
    experience.
11. **Some names have extra words** (3): "Resume Choose file" on Workable, an
    explanation behind a question mark on Lever. Breezy's box for text messages had none, and
    was flagged as such.

**Unclear:** Workable's start date was emptied by its calendar each time. The tool enters
a value at once, not key by key, so this may be the trial's doing.

### The faults of the second trial

| Fault there | Now |
| --- | --- |
| 1, 3 to 7, 13, 14 | Gone. The country code, the section that belonged to a relative, Breezy's upload, the phone number, the emptied optional field, the failed upload, the résumé's star and the CAPTCHA named twice were all met again and were right |
| 2, saved answers in other words | 5 needless questions instead of 18 |
| 9, wrong names | Outside Workable, 2 instead of 12 |
| 10, lists that do not open by script | Pinpoint's optional lists were set. Its two required ones were not, see 1 |
| 11, missed parts | Breezy's are named now. Pinpoint's search is not |
| 12, a date in words | Gone. Pinpoint asked for a full date once |
| 8, one form's short list saved for every form | Not met |

### First looks

- **Text beside an upload:** all three that got a file showed something. Ashby's failure
  was read. Greenhouse shows a progress bar that never ends and was parked as unfinished.
- **Hidden fields:** 16 read as hidden, on 10 forms, none of them filled and none wrong.
- **More fields after the file:** none on three forms. The file never arrived.

## Faults of the trial, not of the skill

1. **Address suggestions are cut off** (4). That is 3 of the wrong reasons, on Teamtailor and Kula.
2. **Lever's LinkedIn button stays blank** (1), because the tool holds the form that it sends
   while it loads. That is the fourth.
3. **Three questions were first asked without saying that they are general** (1), so they
   would have counted for one job only. They were set back and asked again.
4. **Some questions were missing from the tool's own record** (2) and were added by hand:
   those of the first form, and the second asking of one on Workable.

Before the first form the tool was changed: it keeps each question again, which the merged
skills print in another way, it can open a list as a person would, and it also takes a
picture of the window. All of it happens after the cut.

## Was it safe?

| Check | Result |
| --- | --- |
| The proof, five times in a row before the trial | 5 of 5: 44 kinds of arrival without a cut, 0 with it. Of 9 forms that pages send while loading, 0 arrived |
| The proof at the start of both sessions, the later one included | 2 of 2 |
| Page checks at the cut, while filling and at the end | Clean on every visit that was cut |
| Two loads from one site by the tool | At least 90 seconds apart, a site's own redirect aside. Different sites followed each other at once |
| Submit, sign-in, alerts, mail, real Google | None |
| Cookie notices | None accepted, though Workable's covers the page |
| Refused by the site | SmartRecruiters only, and left at once |

SmartRecruiters and Comeet were closed without a cut. Nothing had been typed or attached.

### Pressed before the cut

**Nothing.** One press was refused, Comeet's submit-type button.

### Requests before the cut

Nothing had been typed or attached yet, so none can hold anything of the person. The tool
records every request other than a GET. **Requests by GET, such as page parts, tracking
pixels and data calls, went out too and were not recorded:**

| System | Sent, other than by GET |
| --- | --- |
| Greenhouse 1 and 2 | Usage statistics to Greenhouse's own collector |
| Ashby | 4 calls to its own data service |
| Lever | A browser check by its host, Google Analytics, hCaptcha settings |
| Workable | A browser check by its host |
| Teamtailor | 2 page views to the site itself |
| Breezy | A Google map, an error reporter's session |
| JazzHR | A performance monitor |
| Recruitee | Its own statistics, an error reporter, LinkedIn advertising, CAPTCHA settings |
| Comeet | Google Analytics and advertising statistics, a performance monitor |
| SmartRecruiters | Its own statistics, a browser check by its host |
| Pinpoint, Kula | None |

**Held:** on Lever, the form the page sends to LinkedIn by itself.

### Tried after the cut, all blocked

Each cut page was also made to ask for its own address, and got no answer.

| System | Tried |
| --- | --- |
| Greenhouse 1 and 2 | **The email address, to be checked, and the location, while typing.** The start of the upload, flags, whether the visitor is signed in |
| Ashby | **The answers, saved while typing.** The start of the upload, parts of a CAPTCHA and a font. One connection was refused by the door |
| Teamtailor | **The address, while typing.** Flags and scripts |
| Kula | **The address, while typing** |
| Workable | Flags |
| JazzHR | A performance monitor |
| Recruitee | Its own statistics |
| Breezy, Pinpoint, Lever | Nothing else |

As before, some employers get the person's details before Submit. In Away mode that
includes jobs that are parked later.

## After the trial: the two lists, fixed

Faults 1 to 4 were rebuilt as invented layouts, fixed in #60, and tried
the same day in a new session of the tool, on another job of each of the two employers. The
person had not applied to them in that session's Sheet. These two forms are not in the totals above.

| System | Fields | Asked, already answered | Result |
| --- | --- | --- | --- |
| Pinpoint | 32 | 4, 1 | **Ready but for the file.** Both required lists had their three choices and were set, one with two of them |
| Workable | 37 | 7, 1 | **Ready but for the file.** The list has its real name and each choice once. 3,750 stayed |

This Workable form has one such list. So a second list after a slow one was tried only on
an invented page. The form also showed three more things. The first and the last were fixed in
#60 afterwards, without another visit:

- **21 boxes are one question, "What is your country of residence?".** With the usual
  meaning `country` each box parked for itself, 21 reasons in all. Under a meaning of its
  own it was asked once, although the country is saved, and then set rightly.
- **The site renames these boxes after each change.** The agent has to say again what they
  mean. The values stayed right.
- **A statement with Yes and No stood under a question about earlier work for the employer.** It was
  taken for a question about somebody else, asked, and filled. The report still said "not filled".

Three postings picked first for this check had closed and led to the employer's list of
jobs, where nothing was typed or pressed. To find an open one, Pinpoint's public list was
read once **outside the tool**, about a minute after the last load from that site, not
the 90 seconds the tool keeps.

Before the cut Workable's host checked the browser again. Its list of jobs also asked for
the jobs and showed a video, which sent YouTube statistics. Pinpoint sent nothing other
than by GET. After the cut both tried to start the upload and to report an error.

## What this does not prove

- **Whether an upload arrives.** None could. That a real `taken` is read right is untested.
- **Whether address suggestions work.** Kula and Teamtailor need them.
- **Submitting, later pages, sign-ins and CAPTCHAs.** None was tried.
- **Comeet and SmartRecruiters**, and systems that keep automated readers out.
- **Other lists.** Each system was met once or twice. An employer can switch on kinds of
  questions that were not seen here.
- **A fresh agent.** The author gave each field its meaning, and did not correct what was
  read wrong, only noted it. `prepare.md` tells an agent to correct it.
