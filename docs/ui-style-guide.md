# UI Style Guide

Tapjob should feel like a capable friend with a clipboard: plain, friendly, and
quick to act on. Most people use it on a phone, in short visits, with one
thumb. Use this guide when designing, building, or reviewing anything a person
sees.

This is the first version, written before the app exists. The values below are
the starting point for the token file. Once that file exists, it holds the
values and this guide names the roles. Logo and icon files are in
[brand](brand/README.md).

## Visual Language

- Design the phone screen first, then widen it.
- Violet means "tap here". Use it for the main action, links in text, the
  current navigation item, and the approval control. Do not use it for
  decoration, headings, or status.
- A screen has one main action. Give it the only filled violet button.
- The tap target, a dot in a ring, marks a step that waits for the person's
  approval. Do not use it for anything else.
- Use soft geometry: thick rounded strokes, rounded controls, rounder panels,
  and pill chips, matching the wordmark.
- Keep chrome quiet. Openings, applications, and their status carry the
  emphasis.
- Say what happened and what comes next in plain words. Do not promise an
  outcome the app cannot know, such as getting an interview.
- Reach for a shared control or token first. Add a one-off style only for
  layout or content that nothing else has.

## Color and Themes

Use tokens by role. Do not write literal colors in feature styles.

| Token | Role | Light | Dark |
| --- | --- | --- | --- |
| `background` | Page canvas | `#F6F3FF` | `#1B1533` |
| `card` | Panels and list containers | `#FFFFFF` | `#251E42` |
| `muted` | Neutral hover, chips, disabled fields | `#ECE8F9` | `#2E2650` |
| `foreground` | Text | `#1B1533` | `#F6F3FF` |
| `muted-foreground` | Supporting text | `#645F78` | `#A9A3BD` |
| `primary` | Filled main action, current navigation mark | `#8B6CFF` | `#8B6CFF` |
| `primary-foreground` | Text and icons on `primary` | `#1B1533` | `#1B1533` |
| `link` | Links in text and violet text on a surface | `#5B3FD6` | `#B3A1FF` |
| `border` | Dividers and panel edges | `#DCD6EE` | `#322A52` |
| `border-strong` | Boundaries of controls | `#8E87A6` | `#7A7296` |
| `success` | Positive status text and icons | `#1F7A3A` | `#5FD083` |
| `warning` | Status that needs attention | `#8A5A00` | `#F2C063` |
| `destructive` | Errors and destructive actions | `#C2334D` | `#FF8096` |
| `ring` | Keyboard focus | `#5B3FD6` | `#B3A1FF` |

- The brand names map to these roles: Ink is `foreground` in light mode and
  `background` in dark mode, Violet is `primary`, and Paper is the light
  `background`. Go (`#2E9E4F`) is for filled success marks and icons; text
  uses `success`.
- Put `primary-foreground` on a violet fill, never white. White on Violet is
  3.7:1, below the 4.5:1 that body text needs. Ink on Violet is 4.7:1.
- Violet text on a light surface uses `link`, not `primary`. Violet on Paper
  is 3.4:1.
- Default to light mode and let the person switch between light and dark mode.
  Do not branch on the mode in a feature style; use the tokens.
- Never show status with color alone. Pair it with a word or an icon.
- The pairs in the table were calculated to meet 4.5:1 for text and 3:1 for
  control boundaries. They have not been checked on a device. Check again
  when a value changes.

## Typography

Use the system sans for all interface text, so nothing has to download. The
wordmark is always the SVG and is never typed. Use weights 400, 600, and 700.

| Role | Size / line height | Weight |
| --- | --- | --- |
| Page title | 1.5rem / 1.2 | 700 |
| Section title | 1.125rem / 1.3 | 700 |
| Item title, such as a job title in a list | 1rem / 1.35 | 600 |
| Body | 1rem / 1.5 | 400 |
| Label | 0.875rem / 1.4 | 600 |
| Supporting text and metadata | 0.875rem / 1.5, `muted-foreground` | 400 |
| Button | 1rem | 600 |
| Chip and count | 0.75rem / 1.2 | 600 |

- Use one `h1` per page and choose later heading levels for the outline.
- Keep text at 0.75rem or larger.
- Text inputs use 1rem so phones do not zoom on focus.
- Do not change the case of a job title, employer name, or anything the
  person typed.
- Use tabular digits for dates and counts in a column.
- Let titles and names wrap. Do not cut off a job title or an employer name
  where it is the only place it appears.

## Spacing and Layout

- Use the 4px scale: 4, 8, 12, 16, 20, 24, 32, 40, 48.
- Page content is one column with 16px gutters that respect device safe
  areas. On wider screens it centers at 40rem or less.
- Leave 16px between panels or fields, 8 to 12px within a group, and 6px
  between a label and its control. Panels pad 16px.
- Interactive targets are at least 44px in both dimensions. When a title
  links to its item, the whole row is the target.
- Put the main action where a thumb reaches it: at the bottom of the screen
  on phones, clear of the device's home indicator.
- The page fits at 320px without sideways scrolling.

## Surfaces and Elevation

| Surface | Use | Treatment |
| --- | --- | --- |
| Canvas | The page | `background`, no edge |
| Panel | A group read together | `card`, hairline `border`, 16px radius |
| Inset | A sub-group inside a panel | `muted`, 10px radius, no edge |
| Floating | Menus, sheets, and dialogs | `card`, hairline `border`, one soft shadow |
| Toast | A brief confirmation | Inverted `foreground` fill, no edge |

- Do not nest panels. Inside a panel, separate groups with a divider or an
  inset.
- A list of similar items is one panel with divided rows, not a panel for
  each short item.
- Buttons and text fields have a 12px radius. Chips are pills.
- Use the lowest elevation that separates a surface from the page.

## Motion

- Use 120ms for hover, press, and focus changes, 180ms for menus, sheets,
  and the toast, and 280ms for a large surface entering.
- Animate color, opacity, and small transforms. Do not animate layout, and do
  not move content during a background refresh.
- Put every transition and animation inside
  `@media (prefers-reduced-motion: no-preference)`. The interface must be
  complete without motion.

## Components

- **Buttons.** Filled violet for the one main action. Outline for other
  actions. Text-only for the least important. A destructive action is an
  outline in `destructive` until the person confirms it.
- **Approval.** Anything sent on the person's behalf waits for their
  approval. Show exactly what will be sent, then one filled button whose
  label names the action, such as "Submit application". Never pre-approve,
  and never hide the step behind a setting.
- **Rows.** An opening or an application is a row: title, employer,
  one line of metadata, then its status. The whole row opens the item.
- **Status chip.** A pill with a word, and an icon when it helps. Write the
  status as the person would say it, and use the same word everywhere that
  status appears.
- **Verified opening.** Mark a verified opening with a word and an icon, and
  let the person see where it was checked. Do not use the mark for anything
  the app has not checked.
- **Fields.** A visible label above each field. Placeholder text is never the
  label. Ask only for what the step needs.
- **Navigation.** A bottom bar on phones with at most four destinations, each
  with an icon and a word. The current one carries violet.

## Feedback and States

- Confirm a successful action with the toast: one short sentence that clears
  itself and never covers a control. It is never the only place a fact
  appears.
- Show a field error under its field, in words that say what to enter, such
  as "Enter your email address." Report every problem in a form on the same
  submit.
- Show a load error where the result would have appeared, with a retry when
  retrying can help.
- Show loading with a spinner or a skeleton that takes the same space as
  what it replaces. Content already on screen stays during a refresh.
- An empty screen says what belongs there and offers the one action that
  fills it.
- Say when information was last checked wherever it can go stale, such as an
  application's status.
- Ask for confirmation before a destructive action, in place, naming what
  will be affected.
- Keyboard focus is always visible: a 3px ring in the `ring` color.

## Capitalization

Use Title Case for page titles, navigation items, tabs, and named sections.
Use sentence case for buttons, labels, status chips, help text, and messages.
Preserve the wording and case of job titles, employer names, and anything the
person typed.

| UI element | Examples |
| --- | --- |
| Page titles, navigation items, tabs | Openings, Your Applications |
| Buttons, labels, chips, messages | Submit application, Email address, No applications yet |

Write the product name as Tapjob in text. The lowercase form appears only in
the wordmark.
