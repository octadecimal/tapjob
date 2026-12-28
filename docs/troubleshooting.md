# Troubleshooting

Tapjob stops when it is unsure. It would sooner do nothing than apply twice or
write to the wrong place. A stop is not damage: the screen says “Nothing was
changed” when that is so.

This page goes with the [user guide](user-guide.md). **Whoever set up Tapjob** is
the person who installed it on your computer.

## First steps for any stop

1. Read the whole screen. It says what happened and ends with **What you can do
   next**.
2. Say the sentence it gives.
3. If the same stop comes back, say **“what's my status?”**. Status only reads,
   so it is always safe.
4. If that does not help, ask whoever set up Tapjob, and show them the screen.

Do not try to fix a stop by editing the Sheet, or by deleting anything in the
`.tapjob` or `proof` folders. Those records are what keep an application from
going out twice.

## While setting up

| What you see | What to do |
| --- | --- |
| Gmail and Drive have no account in common | Connect your own Google account to every Google app the agent uses, then say “set up Tapjob”. |
| More than one account is connected | Say which address to use. Tapjob then uses only that one. |
| That is not a whole email address (Claude Code) | Give the full address, exactly as Google shows it. |
| Setup needs the one résumé file | Give the full path of the file, such as `C:\Users\sam\Documents\Sam-Rivera-resume.pdf`. |
| Setup asks for the original résumé name | Give the file name you had before attaching it, including the extension, such as `Sam-Rivera-resume.pdf`. |
| Setup says the résumé is in a temporary folder | Say “keep my résumé in Tapjob” and give its original file name. |
| The chosen résumé file is not there | Put the file back where it was, or give the path of the résumé to use and confirm it. Tapjob never picks another file by itself. |
| Your résumé file has changed | Say “use the new résumé”, or put the earlier file back. |
| You already have a Tapjob Sheet | Say “use my existing Sheet” and which one, if it is yours. Tapjob never makes a second one. |
| An earlier run asked Drive to create your Sheet, and it was not found | Look in Drive, also in the trash. Restore it if it is there. If it is truly gone, say “there is no Sheet”. |
| You picked the wrong account, and no Sheet exists yet | Say “start setup over”. |

You can say **“stop”** during setup and go on another day with “set up Tapjob”.

## Another run holds the lock

Only one Tapjob run may work on your Sheet at a time. A run that is cut off, for
example by closing the thread or the computer, leaves its lock behind.

| What you see | What to do |
| --- | --- |
| Run in progress · last activity a few minutes ago | Another thread is working. Let it finish, or go to that thread and say “stop applying”. |
| Run lock · no activity for 15 minutes or more | Make sure the earlier thread is closed. Then say the sentence the screen gives, such as “set up Tapjob”, and “the old run has stopped” when Tapjob asks. It takes over only after you confirm. |
| Another run on this machine was active a few minutes ago | Wait as long as the screen says, and close other Tapjob threads. |
| The lock belongs to another machine | Finish or stop the run on that computer. If that computer is gone, ask whoever set up Tapjob. |
| An application attempt is still open | Say “check my receipts” first. |

Tapjob waits 15 minutes after the old run's last activity before it takes over,
even when you have confirmed. Until then you can still untick jobs in the Sheet.

## While finding jobs

| What you see | What to do |
| --- | --- |
| Find cannot run | The screen gives the reason. Fix it, then say “find jobs”. |
| A tab changed during the read | Someone edited the Sheet during the search. Stop editing and say “find jobs” again. |
| Earlier applications not confirmed | Answer Tapjob's questions about where you applied before. Until then it approves nothing. |
| Partial results | A source was blocked or needed a sign-in. The screen names it. Say “find more” later. |
| Could not be verified, kept off the list | Tapjob could not read the employer's page. The table gives a link. Look yourself and apply by hand if you want the job. |
| Search stopped · it ran for 30 minutes | Say “find more” to go on. |
| Very few jobs | Say “find more”. If the list stays short, widen your titles or places: see [changing saved answers](user-guide.md#change-your-saved-answers). |
| A job you want is under “Not ticked” | Read the reason beside it. If it waits on a question, answer by number. If another role at that employer is ticked, remove that one and add this one, or say “allow more than one application per employer”. |

## While applying

| What you see | What to do |
| --- | --- |
| ? Uncertain | Tapjob cannot tell whether the application went out. It will not send it again. Say “check my receipts”. See [the next section](#an-application-is-uncertain). |
| ! Needs you | Say “finish the rest”, or “show what needs me” to see each job first. |
| Site blocked | Nothing. Tapjob leaves that site for a day. To try sooner, ask it to try that site again. |
| Finish by hand | Tapjob could not do one step on that form. Say “finish the rest”: it opens the form and tells you which step to do on the page. For a job that wants an application by email, send it yourself and tell Tapjob that you applied. |
| Posting closed before applying | Nothing. If you know it is open, say so with its number, such as “5 is open”. |
| A page looks stuck after Submit | Do not press Submit again. Tell Tapjob what you see. |
| A CAPTCHA appears while you are away | Nothing. Tapjob leaves it for you and goes on. |
| Tapjob stopped answering in the middle of a run | Wait a few minutes. Then start a new thread and say “what's my status?”. See [another run holds the lock](#another-run-holds-the-lock). |
| The wrong answer went on a form | Tell Tapjob which answer is wrong and what it should be. It uses the new one from then on. What was already submitted cannot be taken back. |
| You approved a list by mistake | Say “stop applying” at once, then ask to cancel the rest of the batch. Applications already sent stay sent. |

## An application is uncertain

Uncertain means there is no proof either way. This happens when the page gave
no clear answer after Submit, or when a run was cut off in the middle.

1. Say **“check my receipts”**. A receipt settles it as ✓✓ Confirmed.
2. With no receipt after two days, Tapjob asks you to look. Open the employer's
   site, sign in if you have an account there, and look for your application.
3. Tell Tapjob what you see, in your own words:
   - “It is there.” The application counts as confirmed.
   - “It is not there, it did not go through.” Tapjob accepts this two days or
     more after the attempt. It may then try again, on the same computer that
     made the first attempt.
   - “I am not sure.” Nothing is recorded, and nothing is sent.

Under **Check first**, Tapjob lists jobs where two attempts may both have gone
out. Nothing else is sent until you have looked at those. If both did go out,
say so. Tapjob records it and moves on. It cannot recall either one.

If the first attempt was made on another computer, Tapjob will not repeat it
here. Apply by hand on the employer's site, then tell Tapjob you see it there.

## Your Sheet

| What you see | What to do |
| --- | --- |
| The Sheet is shared | Open the Sheet's sharing settings in Google and remove everyone but yourself. Tapjob works only on a private Sheet. |
| The Sheet is in the trash | Restore it in Google Drive. |
| A heading was changed or emptied | The screen says which and how to put it right. Type the heading back exactly, in row 1. |
| The account is not the one used for setup | Connect only the Google account you set Tapjob up with. |
| The last save did not arrive in the Sheet | Wait a minute and say “what's my status?” again. |
| Google asks to slow down | Nothing. Tapjob waits and reads again. This can take a few minutes. |

What you may edit in the Sheet yourself:

- **Any time:** untick a job in the Jobs tab.
- **Only while nothing is running:** sorting and other changes.
- **Leave alone:** the headings in row 1, the ID columns and the Applications
  tab. Tapjob stops when they no longer read as it wrote them.

To change an answer, [ask Tapjob](user-guide.md#change-your-saved-answers)
instead of typing into the Sheet.

## Your mail

| What you see | What to do |
| --- | --- |
| Mail was not checked completely | A search failed, or the employer's name is too common to search for safely. Say “check my receipts” again later, or look in your mail yourself. |
| Tapjob asks whether a confirmation came | It could not prove whose mailbox it searched, which can happen in Claude Code. Look in your inbox and answer. |
| Tapjob asks whether a message is about an application | It found mail that fits more than one application. It names the sender and the date. Say yes or no, or that you are not sure. |
| No receipt, though the site said the application arrived | Many employers send none. ✓ Submitted is the normal end for those. |

## In Claude Code

| What you see | What to do |
| --- | --- |
| Tapjob says its hook is not running | Close the session. Open the Tapjob folder itself in Claude Code, not a folder above or inside it, and trust the folder when asked. Start a new session. |
| Claude Code asks whether to allow a tool | Allow the tools on the list that whoever set up Tapjob gives you, and `node`, for this folder. Never allow a tool that shares, copies, moves or deletes files, or that sends, drafts, labels or deletes mail. |
| The Google connectors use different accounts | Connect Gmail, Google Drive and Google Sheets to the same Google account in Claude's settings, under Connectors. |

## This computer can only read

One computer is the **writer** for your Sheet. Any other computer with Tapjob can
show your status but cannot find, apply or change anything.

- Go on from the writer computer.
- To move Tapjob to another computer for good, ask whoever set up Tapjob. An
  application first tried on the old computer cannot be tried again from the new
  one.

## Updating your Sheet

| What you see | What to do |
| --- | --- |
| Sheet uses schema `2-to-1`, or “stop for supervised recovery” | A way back to version 1 stopped in the middle. Do not run normal Tapjob steps or edit the Sheet by hand; ask whoever set up Tapjob to finish or inspect it. |
| The Sheet already has a tab named `ApplicationHistory` or a version 2 column name, with no ownership record | Stop everything that uses the Sheet and wait 15 minutes first, then say “update my Sheet” again. Only once Tapjob confirms after that wait that your Sheet is still version 1, rename your own tab or columns (or ask whoever set up Tapjob) and say “update my Sheet” again. |
| An application attempt is still open, or setup is not finished | Say “check my receipts” or finish “set up Tapjob” first, then say “update my Sheet”. |
| This folder is marked as a copy for Sheet migration checks | Ordinary Tapjob steps never run in a copy-marked rehearsal folder. Open your main Tapjob project folder for regular work. |

## Ask whoever set up Tapjob

These are not yours to fix:

- A screen that says to ask them.
- “Status is not available” after an update, or a message about the Sheet's
  version.
- “Records on this machine that the Sheet does not explain.”
- Tapjob's skills are not offered in a new thread.
- A lost, replaced or stolen computer that ran Tapjob.

Their page is [installation](installation.md).
