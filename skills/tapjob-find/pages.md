# Reading real job pages

- **Closed, but the page loads.** A filled job often answers normally: the
  address goes to the general list or a home page, the title is gone, or a line
  says it is no longer open. `open` is `true` only when this job shows with a way
  to apply.
- **A page that needs its script.** One that comes back empty, or as only a
  shell, was not read. Read the employer's own list with `lists.mjs`, or open the page
  in the browser. Otherwise leave `open` out.
- **Old dates.** For a posting older than 60 days, give what shows it is still
  open, seen today, in `openSign`: it is on the employer's current list, or its
  form opens. Without that it is not verified. Leave `postedAt` out when no date
  is shown.
- **What a site allows.** Follow its robots rules and wait between pages. When it
  refuses, limits or challenges you, stop there and put it in `gaps`. Never try
  another address, browser or identity to get around it.
- **Titles.** `titleMatch` compares the work and level with the titles asked for,
  not the words: another name for the same job is `yes`. The same words for
  another job, such as sales or an engineer, are `no`. Another title for work that may
  suit them, or a level beside theirs, is `near`: the person is asked, once for each title.
- **One job, several links.** The same posting number at one employer is one job.
  Give the other links as `aliases`.
- **Where to look.** In two trials, 70% to 90% of the postings a web search found
  were closed. It is best at naming employers who hire for the job: then read
  that employer's [own list](SKILL.md#employers-own-lists), where everything is open. Posts by
  employers in their own trade's community, and small boards for the field, also
  gave mostly open jobs. A general board gave many agency posts and jobs that
  could not be found at the employer. Repeats of a search gave little; other
  titles and other kinds of source gave more.
