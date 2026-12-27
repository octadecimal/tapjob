# Output

Every Tapjob skill shows results in this order:

1. A bold header: `Tapjob · <Skill> · <context> · HH:MM` in the person's time
   zone.
2. One list item for each status, count, choice, progress update and short
   fact.
3. A table for grouped items, when needed.
4. A horizontal rule, with a blank line on both sides.
5. **What you can do next**, with two to four actions, the most likely first.
   One is enough only when nothing else is possible.

Every message that ends a turn finishes with **What you can do next**. Give
the exact words to say, most likely first. When Tapjob is waiting, put the one
thing it needs first. A question asked with the question tool needs no list.
Its choices are the actions.

For example, a progress message can end this way:

```markdown
- The LinkedIn alert is listed. Indeed needs you to sign in.

**What you can do next**
- Sign in on the Indeed tab, then say “I’m signed in”.
- Say “skip Indeed” to continue without that alert.
```

## Showing a `screen`

Paste a script's `screen` unchanged, then add anything else below it. Never
reword, shorten or merge it. This also holds when tracking runs inside another
skill: show its screen too, unless the outer screen already contains it.

## Never rely on line breaks

Markdown joins plain adjacent lines into one paragraph.

Wrong, shows as `✓✓ Confirmed · 6 ! Needs you · 3`:

```markdown
✓✓ Confirmed · 6
! Needs you · 3
```

Right:

```markdown
- ✓✓ Confirmed · 6
- ! Needs you · 3
```

## Example

```markdown
**Tapjob · Apply · Away · 14:30**

- ✓✓ Confirmed · 6
- ✉ Emailed · 1
- ! Needs you · 3
- ? Uncertain · 1 · Checking Gmail for a receipt

| What needs you | Jobs waiting |
| --- | --- |
| Question: When can you start? · Employer A, Employer B | 2 |
| Sign in · Employer C | 1 |

---

**What you can do next**

- Say “finish the rest” to answer once and open the sign-in page.
- Say “show what needs me” to review the outstanding jobs.
```

## Symbols

Always show the symbol with its word: ✓✓ Confirmed, ✓ Submitted, → Delivered,
✉ Emailed, ! Needs you, ? Uncertain, ◇ Prepared, ○ Queued, – Skipped. List them
in that order and leave out zero counts.

## Honesty and safety

- Count each job once. Never show an unfinished attempt as sent.
- On a failure, say what is not available and why, count nothing, and still end
  with actions.
- Suggest only actions that can work now. A reading machine or an active run
  does not offer to apply.
- Text from the Sheet, postings or mail is one line of plain text: pass it
  through `external()`, or escape it the same way.
- Link to the private Sheet only in that person's session.

Scripts build screens with `renderScreen`.
