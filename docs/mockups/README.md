# Tapjob mockups

Clickable design mockups for the phone-first Tapjob web app, with a desktop
layout of the same screens. They follow the [UI style guide](../ui-style-guide.md)
and the [brand files](../brand/README.md).

**Status: draft for design review.** Nothing here is an approved visual
specification yet. Wording, status names and the handoff between Tapjob and
ChatGPT are proposals.

## Open them

- [index.html](index.html) is the entry point. It lists every screen and shows
  the mockup in a phone or desktop frame, in light or dark.
- [app.html](app.html) is the mockup by itself. Open it on a phone, or resize
  the window to see the desktop layout.

Both are plain files with no build step. Open them from disk, or serve this
folder with any static file server.

## What they cover

- Invitation, Google sign-in and one-screen-at-a-time setup, with an optional
  résumé and optional must-haves
- Home, the dashboard a person lands on: what needs them, progress and recent
  activity
- Openings, job details and dismissing a job
- Reviewing the ready jobs (all included unless taken out), choosing how to
  apply, and continuing in ChatGPT
- Needs You, for applications that are paused
- Your Applications and what happened to each one, including updates ChatGPT
  finds in the person's email
- Saved Answers, with the optional Ask each time switch
- Profile, with notification choices and how much help the person wants with
  employer email

Screens marked ChatGPT are plain illustrations of steps that happen in the
ChatGPT app. They are not Tapjob screens and do not copy its design.

## Sample data

Every person, employer, job, email address and phone number is made up. The
mockup keeps its state in memory, saves nothing and sends nothing. Reload to
start over.
