# Tapjob design record

On Dec 23, 2026 (Pacific), the owner chose a set of T3 Code skills for
people they can help directly. The person starts with a broad list, removes
a few jobs and asks Tapjob to apply to the rest. They return to answer
shared questions and handle the sites that need them.

Read the [plan](plans/tapjob-skills.md) for proposed implementation choices,
tests and trial limits. The [source comparison](source-skills-comparison.md)
records the practices behind them. Neither document grants permission to
act on someone's behalf.

## Owner decisions

All entries below come from the owner's Dec 23, 2026 conversations. A1–A5
are from the initial discussion. D1–D38 are from the follow-up discussion,
including the approved text walkthroughs. Later decisions prevail.

### Initial direction

| ID | Decision |
| --- | --- |
| A1 | T3 Code runs the skills and is the sole interface. Use durable storage. No separate app or web UI. |
| A2 | “Apply to all” authorizes submission for every job left on the list. Expect some blocked sites. |
| A3 | The owner sets up each machine for themselves or someone they support. A person without a computer can have a separate Windows account on a shared machine. Each uses their own T3 Code, ChatGPT and Gmail sign-ins. Keep one profile per Windows account and one account active at a time. |
| A4 | **Superseded by D19.** The original proposal used an owner-hosted HTTPS service with release metadata, checksums and tagged archives. Updates retained the prior release for rollback and left user data alone. No live instructions. |
| A5 | Do not merge PR #19's one-job approval flow. That PR closed. |

### Product and storage

| ID | Decision |
| --- | --- |
| D1 | Write fresh skills in this repository. Prefix all names with `tapjob-`. |
| D2 | Learn from both job-hunter and the more specialized résumé skills. Keep personal rules in each person's profile. |
| D3 | Include unemployment filing support and LinkedIn connection and follow-up work. D31 places these later. |
| D4 | Every skill relies on durable records across sessions. |
| D5 | Use a consistent Tapjob format in every skill. |
| D6 | Google Sheets holds the authoritative records. Keep proof files and Submit safety markers locally. D15 governs access. |
| D7 | Give saved answers their own tab. |
| D8 | Setup creates the Sheet in the person's own Google account. |
| D9 | Ask Away or Here when applying. Away records all reachable unknown questions, notes the blocker, closes that application tab and moves on. Guide the person through the leftovers afterward. Here calls for the person and waits. Use the harness question prompt with chat fallback. |
| D10 | Finish the parked jobs in Here. Ask each distinct question once, save it to Answers and release all matching jobs. Park after about ten minutes without a response. The person enters passwords directly in the browser. |
| D11 | Accepted default to date. Use supported profile and résumé facts, write supported short answers and save the answers with authorship. Ask about missing facts. Never invent one. |
| D12 | Search deeply and widely. D34 settles the width question. |
| D13 | Use public sources and alert emails. Set up LinkedIn and Indeed alerts. Revisit signed-in search and possible pace or Here restrictions later. |
| D14 | Read Gmail for alerts, receipts and employer replies. |
| D15 | Use the Gmail and Google Drive apps enabled in ChatGPT desktop. No separate sign-in client, Cloud project or stored token. This replaces earlier proposals under D6, D8 and D14. |
| D16 | **Superseded by D18.** Initially keep the parked app alongside the skills. |
| D17 | Authorize a limited connector check on a throwaway Sheet and one email. Completed once. |
| D18 | Preserve the running demo and snapshot. Make the repository private and remove the web app and deployment files from the main branch. |

### Distribution and authority

| ID | Decision |
| --- | --- |
| D19 | Replace A4 with Git pull. Roll back to a known tag or commit. No update server, release archives or checksum service. |
| D20 | Target Codex in T3 Code first. Consider Claude only if it adds negligible overhead. On Dec 25, 2026 the owner asked for Claude Code too: see [its tools](../skills/shared/connected-tools-claude.md). |
| D21 | Disable deployment with `TAPJOB_DEPLOY_ENABLED=false`. Recorded as done. |
| D22 | Stay private. The owner registers one revocable read-only repository key per machine at setup. Pull can be a step in another skill. |
| D23 | An owner-only skill adds a machine key on request through the GitHub API with browser fallback. List and remove commands remain proposals. |
| D24 | Confirm and save changeable standing permissions per person in Profile. After “apply to all”, defaults cover standard declarations and consents, emailed verification codes and links, email applications when requested by the posting, and writing cover letters. |
| D25 | For new accounts park in Away. In Here prepare registration, hand off passwords and CAPTCHAs and use email verification. Reuse the person's signed-in T3 browser sessions. |
| D26 | Prefer a tailored letter wherever accepted, including optional uploads and text fields. Keep the résumé unchanged. |
| D27 | The worker handles expected emailed verification links or codes, including during registration. |
| D28 | Never automatically resubmit an uncertain attempt. Check Gmail at run end and next start. After two days without a receipt, ask in Here for a site check. Only the person's explicit statement that it failed permits another submission. |
| D29 | No overall cap. Alternate sites, stop using a blocked or rate-limited site for that run and start with about 25 application emails per day. This is a cautious starting policy. |

### Approved conversations and sequencing

| ID | Decision |
| --- | --- |
| D30 | Use a small fixed symbol with each status word, a header, counts, a table where needed and next steps. D33 and D35–D36 refine the layout. |
| D31 | Deliver setup, Sheet reads and writes, find and apply together as the first milestone. LinkedIn skills and unemployment follow later. |
| D32 | Approved `setup-sim@2` replaces `setup-sim@1`. Ask the ten questions up front, confirm permissions, set up alerts and record completion last. The second example with a failed check and skipped alerts was also accepted. |
| D33 | Markdown joins plain adjacent lines. Give each status, choice, progress update and short fact its own list item or table row in every skill. Show the rule and an example in the guide. |
| D34 | Approved `find-sim@1` with D33. Ask width, default wide, show progress by source, verify open postings, show removals and reasons, fit, source, a short list and the Sheet link. Keep the best match per employer by default. Allow chat removals or unticking before “apply to all” and ask Away or Here. |
| D35 | End every skill with useful next actions based on current state. |
| D36 | Put a horizontal rule immediately above “What you can do next”. This replaces the single closing line in D30. |
| D37 | Approved `apply-sim@1` with D35–D36. Show periodic progress in Away, group remaining work by question, account creation, sign-in and CAPTCHA with an estimate. “Finish the rest” starts Here with shared questions, counts and employers, then prepared sites one by one. Carry timeouts forward and check uncertain jobs for receipts. |
| D38 | Draft a plan and open a plan PR with this record and the comparison. The owner must approve merge and separately authorize implementation. No real trials are authorized. |

### Details preserved from the walkthroughs

Setup reads the selected résumé and derives the application address from
Gmail metadata. It creates seven tabs and separates direct facts from
provisional inferences. It asks these ten prompts before confirming the
scoped, dated permissions.

1. Which job titles should we look for?
2. Where can you work, including remote and on-site limits?
3. What pay floor should filter postings? This stays off forms.
4. For required salary questions, what approved figure fits which currency,
   pay period and pay basis, or should I ask each time?
5. Where are you authorized to work?
6. Where do you need sponsorship?
7. What citizenship answer applies for each country?
8. When can you start, would you relocate and which employers should I skip?
9. Which reference or portfolio links may I use, and where?
10. How should I handle optional demographic questions?

Store answers 5–7 separately by country. Leave optional salary blank.
Unknown posting pay does not disqualify a job. Ask about materially new
commitments, missing history or job-specific eligibility when needed.
Show how to fix failed checks. Report skipped alerts accurately.

Find asks which roles to queue. Collect wide enough to support all three.

- **Everything that matches** applies the title, location and pay filters.
- **Must-haves met** requires evidence for the listed hard requirements.
- **Best fits** selects the strongest matches among those meeting must-haves.

Show strong, fair and a stretch. Remove already-applied, excluded,
below-floor and duplicate postings with reasons. Preserve stable choices
when the person says “remove 4, 9”. After “apply to all”, offer both modes.

- **Away** works through the list and saves the blockers for later.
- **Here** calls for help as each blocker appears.

The following is a fresh illustration of the approved text layout. Exact glyphs, example counts and wording are proposals.
Use two to four feasible actions with the most likely first when available.
Render a link to the actual private Sheet only in the person's session.

> **Tapjob · Apply · Away · 14:30**
>
> - ✓✓ Confirmed · 6
> - ✉ Emailed · 1
> - ! Needs you · 3
> - ? Uncertain · 1 · Checking Gmail for a receipt
> - Estimated time with you · about 5 minutes
>
> | What needs you | Jobs waiting |
> | --- | --- |
> | One missing availability answer · Employer A and Employer B | 2 |
> | Sign in · Employer C | 1 |
>
> ---
>
> **What you can do next**
>
> - Say “finish the rest” to answer once and open the sign-in page.
> - Say “show what needs me” to review the outstanding jobs.

In Here, show the employer, original field, choices and number of jobs
each answer unlocks. Only ask once where meaning and scope really match.
Prepare the next form before asking for help on that site.

## Evidence and limits

The Dec 23, 2026 review collected these observations. They are evidence
for testing priorities. No past permission transfers to a new run.

| Source | Observed | Limits and implications |
| --- | --- | --- |
| D17 connector check in T3 Code | Created tabs and headers, appended 50 single rows in 22.6 seconds and 20 together in 0.3 seconds. Read all 70 without gaps or duplicates, queried ranges, found a row by ID, changed individual cells and added a tab. Gmail search and a filtered message read worked. No prompts or throttling observed. | This was one account. Observed limits were 50,000 cells per row search and 100 Gmail results per page. Batch, page and check actual limits. Multiple writers, other accounts, attachments, unattended operation and alternate runtimes remain unproved. |
| Earlier operational history | Two recent saved searches had seven and four jobs, all already applied to. About six different places held history. Outreach layout, contacts, channel and reply state were inconsistent. | Measure fresh eligible yield early. Resolve past applications on first need. |
| November and December experience | A roughly 16-hour November run left 151 deferred, ten email drafts awaiting approval and four unconfirmed submissions. A December fill-only run of 21 left eight manual, seven needing answers, three prepared and three skipped. | Missing facts dominated. Ask the ten prompts early, reuse scoped answers and check receipts. |
| Synthetic practice, Dec 23 | Twelve forms in about 4.4 worker minutes. Five correct single submissions. CAPTCHA, account creation and an unknown code parked. Two consent boxes parked without standing consent. A recorded submission followed by an error stayed uncertain. A restart did not duplicate a submission. | These are selected observations, not a complete outcome breakdown or a real-site throughput forecast. Test with and without consent. Refresh any real sample only after approval. |
| T3 Code observations | Scratch threads could start in new folders. Browser tools including upload worked inside a T3 thread. Typing used plain text. Phone prompts were available. | Use a persistent project. Keep secrets with the person. Phone CAPTCHA handling, unattended prompt behavior and account eligibility remain unverified. |
| Repository history | PRs #20 and #21 merged through `1c4724b`. The private repository retains contributor files, branding, plans and reduced CI. The `web-app-final` tag and `snapshot/web-app-2026-12-23` branch preserve `ed51595`. The server still ran the demo at handoff. | Leave the server untouched. The [retired plan](plans/iteration-1.md) records that its connected acceptance check never ran. |

## Choices set aside and questions still open

- D6 and D15 displaced both a local master with a Sheet mirror and a
  purely local store. The review also set aside a custom sign-in helper,
  service account credentials, per-Sheet scripts, browser-driven Sheets,
  a preview connector, browser Gmail and app-password IMAP.
- D19 and D22 close the download hosting and public access questions.
  Distribution uses the private repository. Revoking access prevents
  future pulls and cannot recall existing copies.
- D9 drops unattended open tabs. D24 narrows the earlier blanket ban on
  sending mail to allow only authorized application email. It gives no
  authority to label, archive, delete, reply or conduct outreach.
- D31 displaced a trial-first approach. Earlier real-site candidates may
  have expired. The [verification sequence](plans/tapjob-skills.md#trial-boundaries)
  separates practice from real activity.
- The [proposed contracts](plans/tapjob-skills.md#proposed-contracts)
  cover columns, folder layout, installation, locking and live edits.
  Confirm the read-only status skill, narrow tracking scope and owner key
  administration timing with the plan. Broader tracking, LinkedIn,
  unemployment and runtime expansion need later scoping.
