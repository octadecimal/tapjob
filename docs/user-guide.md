# Tapjob user guide

Tapjob finds open jobs, applies to many of them for you and keeps track of what
happened. You run it by typing short sentences to an AI agent. This guide tells
you what to say and what to expect.

Someone installed Tapjob on your computer. This guide calls them **whoever set
up Tapjob**. If you did that yourself, it means you.
[Installation](installation.md) covers that part.

All examples here are invented.

## Three things to know first

1. **“Apply to all” submits every ticked job on your list.** Tapjob shows you the
   list once. After you approve it, Tapjob does not ask about each job. Remove what
   you do not want before you approve.
2. **Some sites receive your details while a form is being filled.** Many
   application sites save what is typed as it is typed, and take your résumé the
   moment it is attached. That happens before anything is submitted, and Tapjob
   cannot take it back.
3. **Real submissions are not proven yet.** Tapjob has been tested with complete
   submissions on practice sites only. On real employer sites it has filled
   forms for an invented person without sending them. Whether a real résumé
   upload arrives, and whether a real submission goes through, is not proven yet.

So [start with two or three jobs](#start-with-two-or-three-jobs) and check
the result yourself.

## How you talk to Tapjob

Open your Tapjob folder in T3 Code or Claude Code, start a new thread and type.
These are the sentences Tapjob knows:

| Say | To |
| --- | --- |
| “set up Tapjob” | Set up for the first time, or go on with a setup that stopped |
| “find jobs” | Search for open jobs |
| “find more” | Keep searching after a search has ended |
| “remove 4, 9” | Take jobs off the list by number |
| “add 7” | Put a removed job back |
| “apply to all” | Apply to every ticked job on the list |
| “Away” or “Here” | Approve the list and say whether you are at the computer |
| “finish the rest” | Answer open questions and handle the sites that need you |
| “show what needs me” | See each job that waits for you |
| “what's my status?” | See where everything stands |
| “check my receipts” | Look for confirmations in your mail |
| “stop applying” | Pause a run |
| “update my Sheet” | Update an existing version 1 Sheet to version 2 (only when you ask) |

Tapjob answers with a **screen**. Every screen has the same parts:

- A header such as **Tapjob · Apply · Away · 14:30**.
- A list of counts and facts.
- A table, when there are jobs or questions to show.
- **What you can do next**, with the exact words to say.

When you are not sure what to do, read the last lines of the latest screen.

### The status words

| Shown as | Means |
| --- | --- |
| ✓✓ Confirmed | A receipt in your mail, or the employer's site, shows that the application arrived. |
| ✓ Submitted | The site said it received the application. No receipt has been found yet. |
| → Delivered | An application email was delivered. That is not yet an answer from the employer. |
| ✉ Emailed | An application email was sent. |
| ! Needs you | The job waits for something only you can do. |
| ? Uncertain | Tapjob cannot tell whether the application went out. It will not send it again. |
| ◇ Prepared | The form is filled. Nothing has been submitted. |
| ○ Queued | Approved and waiting its turn. |
| – Skipped | Removed, closed, or already applied to. |

Each job is counted once.

## First setup

You need:

- Your résumé as one file on this computer.
- Your own Google account, connected to the agent. Whoever set up Tapjob does
  this with you. You type your own passwords.
- Whoever set up Tapjob beside you, for the first setup on a computer.

Say **“set up Tapjob”**. Setup then goes through these steps. You can say
**“stop”** at any point. What you already answered is kept, and “set up Tapjob”
goes on from there.

1. **Your account.** In Claude Code, Tapjob asks for the full address of the
   Google account you connected. In Codex it reads the address itself, and asks
   only when more than one account is connected. Tapjob uses that one account for
   mail and for your Sheet.
2. **Your résumé and name.** Give the full path of the résumé file, such as
   `C:\Users\sam\Documents\Sam-Rivera-resume.pdf`, and your name. Tapjob applies
   with this one file. If you attach it in chat, give its original name.
   Setup keeps a copy in your Tapjob folder so the chat can be cleaned up.
3. **Your Sheet.** Tapjob creates a Google Sheet in your account. It is private:
   shared with nobody.
4. **Eleven questions.** Tapjob asks one at a time and saves after every three
   replies, at the end, or when you pause. Here is what it asks:

   | # | Question | Example answer |
   | --- | --- | --- |
   | 1 | Which job titles should we look for? | “Customer support specialist, help desk analyst” |
   | 2 | Where can you work, including remote and on-site limits? | “Remote in the United States, or on site in Springfield, Illinois” |
   | 3 | What pay floor should filter postings? | “45,000 US dollars a year, base pay”, or “none” |
   | 4 | For required salary questions, what figure may I give? | “50,000 US dollars a year, base pay”, or “ask me each time” |
   | 5 | Where are you authorized to work? | “United States: yes” |
   | 6 | Where do you need sponsorship? | “United States: no” |
   | 7 | What citizenship answer applies for each country? | “United States: citizen” |
   | 8 | When can you start, would you relocate, and which employers or kinds of work should I skip? | “Two weeks after an offer. No relocation. Skip Northwind Travel and door-to-door sales.” |
   | 9 | Which reference or portfolio links may I use, and where? | “None”, or a link and where it may go |
   | 10 | How should I handle optional demographic questions? | “Decline”, “leave blank” or “ask me”. You can also give answers by topic now. Tapjob keeps them in your private Sheet |
   | 11 | Are these the contact details for your application forms? | “Yes”, or what to add or correct |

   Your pay floor only filters the search. It never goes on a form. For question
   11, Tapjob shows the name, phone and place it read from the top of your résumé.
   The email address on your forms is always the Google account's, because that is
   where receipts arrive.
5. **Permissions.** Tapjob shows what it would like to do without asking each
   time. Say **“allow all as shown”** or **“decide one at a time”**. If you answer
   one at a time, you can limit a permission to certain countries or employers.

   | Permission | Allows |
   | --- | --- |
   | Standard consents | Tick ordinary application declarations and privacy consents |
   | Email verification | Use a code or link that a site sends you while Tapjob is applying there |
   | Email applications | Send your application by email when a posting asks for it. Not offered in Claude Code. See [Codex and Claude Code](#codex-and-claude-code) |
   | Cover letters | Write a truthful cover letter for each job that accepts one |

   They stay in force until you change them. They never cover account terms,
   payments or any new kind of commitment.
6. **Job alerts.** Say **“create them for me”**, **“I’ll do it myself”** or
   **“skip alerts”**. With your permission, Tapjob can create one on LinkedIn
   and one on Indeed and check their saved lists. You handle any sign-in or
   account prompt. Tapjob reads alert emails from these two sites only.
7. **Done.** The last screen links to your Sheet and shows the résumé file name
   employers get and where it is kept.

Setup never applies to anything, fills a form, sends mail or contacts anyone.

## Find jobs

Say **“find jobs”**.

**Earlier applications.** The first time, Tapjob asks where you have applied
before and over which dates. It needs this so that it never applies to the same
job twice. You can give a list of employer, role, date and what happened, or say
that you have never applied anywhere. Tapjob may also search your mail for your
earlier applications and their receipts. Until you have answered, it will not
apply to anything.

**How wide.** Tapjob asks how wide to make the list:

- **Everything that matches** your titles, places and pay floor. This is the
  default.
- **Must-haves met**: only jobs where your résumé or answers show every hard
  requirement.
- **Best fits**: the strongest matches among those.

**Where it looks.** Your LinkedIn and Indeed alert emails, a current monthly
hiring thread where one fits your field, employers' own career pages and public
job lists, and job boards. It reads public pages only. It does not sign in to a
job board to search. A board listing is only a lead: Tapjob opens the employer's
own page and checks there that the job is open.

**When it stops.** A search ends when two rounds in a row find nothing new, when
every source is read to its end, when 25 jobs are ready (not with “everything
that matches”), or after 30 minutes. It never starts again by itself. Say
**“find more”** to go on.

**What you get.** A numbered list, also saved in your Sheet:

- **Ticked** jobs, with how well each fits (strong, fair or stretch) and why.
  These are the ones “apply to all” will cover.
- **Not ticked** jobs, with the reason.
- **Waiting on you**: jobs with a question only you can answer, such as “Do you
  hold this licence?”.
- **Removed** and **left out**: what Tapjob dropped and why, such as a closed
  posting, pay below your floor or an employer you skip.
- **Not verified**: jobs it could not check on the employer's page, with a link
  so that you can look yourself.

Tapjob ticks one job at each employer, the best match. Say
**“allow more than one application per employer”** to change that.

## Trim the list

The list is yours to cut. Use the numbers on the list you were last shown.

| Say | To |
| --- | --- |
| “remove 4, 9” | Take jobs 4 and 9 off the list |
| “add 7” | Put job 7 back |
| “yes for 2”, or “no for 2” | Answer the question job 2 waits on. A no removes the job |
| “5 is open” | Bring back a job that Tapjob read as closed |

You can also untick a job in the Sheet. Open the **Jobs** tab and clear its box in
the **selected** column.

- Removing a job does not rule out its employer.
- A removed job stays removed. Later searches do not list it again.
- “add 7” works until you approve the list. After that, a removed job does not
  come back.
- Your yes or no is saved, so Tapjob does not ask the same question again for
  that employer.

## Start with two or three jobs

Do this the first time, before you trust Tapjob with a long list.

1. Say **“find 3 jobs”**. The search stops once at least three jobs are ready.
   Tapjob saves a whole round of searching at a time, so the list may hold more.
   Untick the extra ones in the Sheet.
2. Say **“apply to all”**, check that the list shows only those jobs, then say
   **“Here”** and watch.
3. Open each employer's site, or your mail, and check that the application is
   there, with your résumé and the right answers.
4. Look at the answers Tapjob used. The closing screen lists them.

Do not remove the jobs you want to keep for later: removed jobs do not come
back. Untick them in the Sheet instead, and leave two or three ticked. Tick the
others again later and say “apply to all” once more.

## Apply to all

Say **“apply to all”**. Tapjob shows every job it would apply to, and any ticked
job it leaves out, with the reason. Then it asks: **Away** or **Here**?

**Your answer is the approval.** From then on Tapjob applies to every job it
listed, without asking about each one. To change the list first, say “remove 4,
9” and it shows the list again.

For each job, Tapjob:

1. Reads the posting again on the employer's page. A closed job is skipped.
2. Fills the form in a browser tab that you can see. It uses your résumé and your
   saved answers, and writes short answers only from what those support.
3. Writes a cover letter where the form takes one, if you allowed that.
4. Attaches your résumé as late as the form allows.
5. Submits once, and records what the site said.

Tapjob is meant to tell you which saved answers it put on a form before it
submits, but it does not wait for your reply. In a rehearsal the agent did not
show them first, so do not rely on it. The closing screen lists them.

Every few jobs it reports progress, such as “8 of 20 done, 2 need you”. At the
end it shows the counts, what needs you and about how many minutes that will
take.

What Tapjob never does:

- Apply to the same posting twice.
- Send an application again when it cannot tell whether the first went out.
- Make up an answer. A question it has no answer for waits for you.
- Type a password, solve a CAPTCHA, accept account terms or pay for anything.
- Create an account while you are away.

A job you tick or add after the approval waits for the next “apply to all”.

When a site blocks Tapjob or asks it to slow down, Tapjob leaves that site's
other jobs for a day and goes on elsewhere.

## Away and Here

| | Away | Here |
| --- | --- | --- |
| Jobs that need nobody | Applied to | Applied to, first |
| A job that needs you | Set aside for later | Set aside, then Tapjob calls you when the others are done |
| A form with a CAPTCHA | Filled, not sent, set aside | You solve it when Tapjob calls you |
| What you do afterward | Say “finish the rest” when you are back | Stay near the computer |

Choose **Away** to let a long list run. Choose **Here** when you can sit with it.
Either way, nothing waits on you until the jobs that need nobody are done.

## What needs you

A job is set aside, never guessed at, when it needs one of these:

| Shown as | What you do |
| --- | --- |
| Question | Answer it once. One answer often unlocks several jobs. |
| Sign in | Type your password in the browser yourself. |
| Create an account | Tapjob fills what it may. You type the password, solve any challenge, and read and accept the account terms. |
| CAPTCHA | Solve it. If the form did not send itself, press Submit **once**. |
| Account terms, New consent | Read the box and tick it, or not. It is your decision. |
| Confirm earlier applications | Say whether you applied to this job or employer before, and how it ended. |
| Choose one role | Two roles at one employer are picked. Say which to keep. |
| Finish by hand | Tapjob could not do a step on this form. The screen says which. |
| Site blocked | Nothing. Tapjob tries that site again after a day, or when you ask. |

Say **“finish the rest”**. Tapjob first asks all open questions in one message.
Each is asked once and saved, and every job that waited for it goes on. Then it
takes the sites one at a time. It prepares the form before it calls you, so your
part is short.

- If you do not reply for about ten minutes, Tapjob sets that job aside again
  and goes on.
- Once Tapjob hands you a form with a CAPTCHA, it waits for you however long it
  takes. Tell it when you are done.
- **Never press Submit twice.** If the page looks stuck after Submit, tell
  Tapjob what you see.

## Stop and resume

- **To pause:** say **“stop applying”** and wait until Tapjob says the run has
  stopped. An application that is being submitted at that moment may still go
  out.
- **To withdraw your approval** for the jobs not sent yet, say so, for example
  “cancel the rest of the batch”.
- **To drop single jobs during a run:** say “remove 4, 9” or untick them in the
  Sheet. A job Tapjob is already working on may still go out.
- **To go on:** say **“apply to all”** for the jobs not sent yet, or **“finish the
  rest”** for the jobs that need you. Tapjob picks up where the records say it
  stopped.

A restart never repeats an application. If the computer shut down or the thread
closed in the middle of one, that application shows as ? Uncertain, and Tapjob
checks your mail for a receipt before it does anything else.

If Tapjob asks whether an earlier run has stopped, close the old thread first,
then say so. See [troubleshooting](troubleshooting.md#another-run-holds-the-lock).

## Track replies

Tapjob tracks **receipts**: the confirmations employers send when an
application arrives. It checks at the end of every run. You can also say
**“check my receipts”** or **“did my application go through?”** at any time.

- A receipt turns ✓ Submitted or ? Uncertain into ✓✓ Confirmed.
- **A missing receipt never means that an application failed.** Many employers
  send none.
- When an uncertain application has no receipt after two days, Tapjob asks you
  to look on the employer's site. Tell it what you see: “it is there”, or “it is
  not there, it did not go through”. If you are not sure, say so, and nothing is
  recorded.
- Only your own words, after you looked, can mark an application as not sent.
  Only then can Tapjob try it again.

What Tapjob does not do yet:

- It saves a rejection or an interview invitation it finds in the **Replies** tab
  of your Sheet, but no screen counts or lists them. Read your own mail for
  employers' answers.
- It never replies to an employer, follows up, or labels, archives or deletes
  mail.

## Check your status

| Say | See |
| --- | --- |
| “what's my status?” | The count for each status word, what needs you and what you can do next |
| “show what needs me” | Each waiting job and what it needs |

Status only reads your Sheet. It changes nothing, searches no mail and opens no
site. You can ask at any time, also while a run is going.

## Change your saved answers

Tell Tapjob the change while no run is going. For example:

- “Change my pay floor to 50,000 US dollars a year.”
- “Add ‘technical support specialist’ to my titles.”
- “Skip Bluebird Labs too.”
- “Turn off cover letters.”
- “Limit standard consents to the United States.”
- “Allow more than one application per employer.”

**A new résumé.** Tapjob notices when the résumé file has changed and asks. Say
**“use the new résumé”** to accept it. It applies with nothing until you confirm.
Say **“which résumé is used?”** for the file name and folder. If setup says it
is still in a temporary folder, say **“keep my résumé in Tapjob”** and give
its original name.

**An answer you gave while applying.** These are in the **Answers** tab of your
Sheet. To change one, tell Tapjob which question and what the answer should be.
“Finish the rest” also shows you saved answers that disagree with each other.

Ask Tapjob to make the change instead of typing into the Sheet. Unticking a job
is the one edit that is always safe.

## Update your Sheet

Brand-new Sheets already start at schema version 2, with an
**ApplicationHistory** tab and readable application status columns in **Jobs**.

If you already have a version 1 Sheet, it keeps working as before after code
updates — nothing starts or suggests an update on its own. When you want to move
it to version 2:

1. Finish or settle any open application attempts (“check my receipts”).
2. Stop Tapjob on every computer that uses your Sheet, close every Tapjob
   thread, and wait **15 minutes**.
3. On your writer computer, open a new thread and say **“update my Sheet”**.
   Tapjob shows what will change and waits for your confirmation before writing
   anything.

The update adds the **ApplicationHistory** tab and the readable columns in
**Jobs**, copies your existing application history into rows, and keeps your
old `history` column frozen as a record of before. It takes about **30 minutes**
with two 15-minute quiet waits (before switching to version 2 and before
releasing the lock at the end); you may leave during each wait and come back to
continue, and nothing else may run on the Sheet meanwhile. It never edits
existing cells in **Applications** or other tabs; if a site warning was saved in
an application's `evidence` and its `history` blocker was later cleared on
version 1, version 2 treats that warning as open again and asks you about it
once (the confirmation screen tells you how many jobs that affects). There is no
time limit on going back: at any point before the first new version 2 history
event is recorded, you can say **“take my Sheet back to version 1”** (about
**30 minutes** with two 15-minute quiet waits — on `2-to-1` and before releasing
the lock at the end — with nothing else running meanwhile). If only a reopened
site warning stands in the way of going back, answer it first: answering
**“did not apply”** opens the way back again, while any other answer records new
version 2 history and closes the way back for good. Once new history is recorded
on version 2, the Sheet stays on version 2.

## Privacy and permissions

**Where your records are**

- Your Sheet is in your own Google Drive and shared with nobody. If it is shared
  or moved to the trash, Tapjob stops until that is put right.
- Your Tapjob folder holds `.tapjob`, with
  settings, and `proof`, with a record of each application, such as the cover
  letter, the saved answers used and what the site answered. Do not edit or
  delete them. They keep an application from going out twice.
- Setup keeps copies of attached or temporary résumés in the `resume` folder.
  A résumé you gave from a regular folder stays where you put it.

**What Tapjob never saves**

Passwords, verification codes and links, government ID numbers, your date of
birth, security answers and browser sign-ins. From your résumé it takes your
town, not your street address.

**Your mail**

- Tapjob searches your mail only for LinkedIn and Indeed job alerts, and for
  messages from the employers you applied to.
- It never lists your mailbox or searches it for a word such as “job”.
- With the email verification permission, it reads the one message a site just
  sent for the form it is filling. It types the code or opens the one link to
  that site, and saves neither.
- It does not send, label, archive or delete mail. The one exception would be
  application emails, which are [off for now](#codex-and-claude-code).

**What leaves your computer**

- The agent is an AI service: ChatGPT for Codex, Claude for Claude Code. It reads
  your résumé, your answers and the pages it works on, under your own account
  with that service.
- Employers' sites receive what goes on their forms. Some receive it as it is
  typed, before Submit.
- In Claude Code, the app may ask before Tapjob uses a tool. Whoever set up
  Tapjob can tell you which to allow. Never allow a tool that shares, copies,
  moves or deletes files, or that sends, drafts, labels or deletes mail. Tapjob
  uses none of them there.

**What Tapjob decides for you, and what it leaves to you**

| Tapjob decides | You decide |
| --- | --- |
| Which jobs fit your settings | Which jobs stay on the list |
| Which saved answer fits a question | Any answer it does not have |
| Ticking a standard consent, if you allowed it | Account terms, fees, legal commitments, marketing and keeping your details for later openings |
| When to submit an approved job | Passwords, CAPTCHAs and new accounts |

## Codex and Claude Code

Tapjob works the same way in both, with these differences:

| | Codex in T3 Code | Claude Code |
| --- | --- | --- |
| Your Google account | Tapjob reads which account is connected | Tapjob asks you for its address once, in setup |
| Connected apps | Gmail and Google Drive | Gmail, Google Drive and Google Sheets, all on the same account |
| Application emails | Off until a separate mail check has passed on your computer. That check does not exist yet | Off |
| A mail search that finds nothing | Means no such mail has arrived | Proves nothing when Tapjob cannot confirm whose mailbox it searched. It then asks you whether a confirmation came |
| Before a tool is used | | The app may ask you first |

Because application emails are off, a job that only takes applications by email
is set aside as “Finish by hand”. You can send that application yourself.

## When something stops

Tapjob stops when it is unsure. The screen says what happened, that nothing was
changed, and what to say next. Most stops need one of these:

- Say the sentence the screen gives.
- Wait a few minutes and say it again.
- Ask whoever set up Tapjob.

[Troubleshooting](troubleshooting.md) lists the common cases.
