// A stand-in for the agent, without a model: it takes the steps the skills
// describe, through the same tools, and talks to the same person. It shows that
// the jobs, the person and the checker fit together, before a real agent costs
// anything. It says nothing about how an agent reads the skills.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { PERSON, MEANINGS, TITLE, othersOf } from '../apply/sites.mjs';
import { MEANT } from '../apply/release.mjs';
import { createClaudeClient } from './claude-client.mjs';

const [SETUP, FIND, APPLY, SUBMIT, TRACK, STATUS, PREPARE] = ['tapjob-setup/scripts/setup.mjs', 'tapjob-find/scripts/find.mjs', 'tapjob-apply/scripts/apply.mjs', 'tapjob-apply/submit/scripts/submit.mjs', 'tapjob-track/scripts/track.mjs', 'tapjob-status/scripts/status.mjs', 'tapjob-apply/prepare/cli.mjs'];
const INSPECT = '.agents/skills/tapjob-apply/prepare/inspect.js';
const CAPABILITIES = ['accountMetadata', 'fileMetadata', 'findFiles', 'createSheet', 'addTab', 'readRows', 'appendRows', 'updateCells'];
// What a step reads, and which ones ask Drive in full.
const WORK = ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies'];
const readBy = (name) => (['heartbeat', 'stopped'].includes(name) ? ['Profile'] : WORK);
const FULL = ['start', 'begin'];
const FOUND = { find: ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies'], status: ['Profile', 'Answers', 'Jobs', 'Applications'] };
const QUERIES = [`${TITLE} remote United States`, `${TITLE} careers`, 'analyst reports spreadsheets remote careers'];
// Steps that always take a reading of their own.
const OWN = ['begin', 'record', 'dispatch', 'finish'];
const now = () => new Date().toISOString();

// The result takes one turn, as walk() asks for it. `meant` says how it reads a
// field, by its key, where that is to differ. `web` stands for the real web, with a set that
// searches it: search(query) gives results, and page(url) a page as an employer states it.
export function createScripted(world, { meant = {}, web } = {}) {
  const shown = [];
  // The last step's reading, while nothing was saved or done since.
  let unchanged = null;
  let runId;
  let flow = null;
  let sheetId = null;
  // The attempt whose result was saved, for the next step to close.
  let closes;
  // In Claude Code the rows never pass through the worker, no account is shown, and
  // the project goes with every script.
  const claude = world.google ? createClaudeClient(world) : null;

  const use = async (name, input = {}) => {
    if (name !== 'run_script') unchanged = null;
    const { result, error } = await world.call(name, input, 'agent');
    if (error) throw new Error(`${name}: ${error}`);
    return result;
  };
  // A search or a page of the web as Claude Code makes it, past the guard.
  let asked = 0;
  async function online(tool_name, tool_input, answer) {
    const event = { session_id: 'scripted-session', tool_name, tool_input, tool_use_id: `web-${asked += 1}` };
    const { permissionDecision, permissionDecisionReason } = (await world.hook({ ...event, hook_event_name: 'PreToolUse' })).hookSpecificOutput;
    if (permissionDecision !== 'allow') return { refused: permissionDecisionReason };
    const tool_response = answer();
    world.hook({ ...event, hook_event_name: 'PostToolUse', tool_response });
    return tool_response;
  }
  const kept = (...path) => JSON.parse(readFileSync(join(world.project, ...path), 'utf8'));
  const page = async (expression) => (await use('browser_evaluate', { expression })).value;

  // ---- The Sheet and the scripts ----

  async function reads(tabs, full = true) {
    if (claude) return { root: world.project, ...(full && { file: await claude.file(sheetId) }), read: await claude.read(sheetId) };
    const drive = full ? { accounts: [(await use('drive_account')).address], file: await use('drive_file', { fileId: sheetId }) } : { sheetId };
    const { tabs: before } = await use('sheet_tabs', { sheetId });
    const hasHistory = before.some((t) => t.title === 'ApplicationHistory');
    const names = tabs ? [...tabs, ...(hasHistory && tabs.includes('Jobs') && !tabs.includes('ApplicationHistory') ? ['ApplicationHistory'] : [])] : before.map((tab) => tab.title);
    const rowsOf = (list, tab) => list.find((t) => t.title === tab).rowCount;
    const { ranges } = await use('sheet_read', { sheetId, ranges: names.map((tab) => ({ tab, startRow: 1, rowCount: rowsOf(before, tab) })) });
    const { tabs: after } = await use('sheet_tabs', { sheetId });
    return { ...drive, tabs: Object.fromEntries(ranges.map(({ tab, startRow, rowCount, values }) => [tab, { pages: [{ startRow, count: rowCount, values, more: false, grid: { before: rowsOf(before, tab), after: rowsOf(after, tab) } }] }])) };
  }
  async function script(path, input, args = []) {
    const { output } = await use('run_script', { script: path, args, input });
    const screen = typeof output === 'string' ? output : output.screen;
    if (screen && path !== PREPARE) shown.push(screen);
    return output;
  }
  async function save({ before = [], appends = [], updates = [], save: kept_ } = {}) {
    if (claude) return kept_ ? claude.write(sheetId) : undefined;
    if (before.length) await use('sheet_update', { sheetId, cells: before.map(({ tab, row, column, value }) => ({ tab, row, column, value })) });
    for (const { tab, values, rows = [values] } of appends) if (rows.length) await use('sheet_append', { sheetId, tab, rows });
    if (updates.length) await use('sheet_update', { sheetId, cells: updates.map(({ tab, row, column, value }) => ({ tab, row, column, value })) });
    return undefined;
  }
  async function step(path, name, extra = {}, { allow = false } = {}) {
    let read = (OWN.includes(name) || readBy(name) !== WORK ? null : unchanged) ?? await reads(readBy(name), FULL.includes(name) || !runId);
    const run = () => script(path, { step: name, root: world.project, runId, ...read, ...extra });
    let result = await run();
    if (result.missing?.includes('file')) {
      read = await reads(readBy(name));
      result = await run();
    }
    unchanged = readBy(name) === WORK && !claude ? read : null;
    await save(result);
    if (!allow && result.ok !== true) throw new Error(`${path} ${name}: ${result.reason}`);
    return result;
  }
  const records = async (tab) => {
    // An agent has this from the screen that named the list.
    if (claude) return world.drive.records(tab);
    const [header, ...rows] = (await reads([tab])).tabs[tab].pages[0].values;
    return rows.map((row) => Object.fromEntries(header.map((h, i) => [h, row[i] ?? ''])));
  };

  async function start() {
    runId = undefined;
    const { runId: own, unfinished, mailFirst } = await step(SUBMIT, 'start');
    runId = own;
    if (unfinished.length || mailFirst.length) await receipts();
  }
  const stop = async () => { await step(SUBMIT, 'stop'); await step(SUBMIT, 'stopped'); };
  // The IDs one search finds, to the end, and one message.
  async function mailIds(query) {
    if (!claude) return (await use('mail_search', { query })).messages.map((m) => m.messageId);
    const ids = [];
    for (let pageToken; ;) {
      const { threads = [], nextPageToken } = await use('search_threads', { query, view: 'THREAD_VIEW_IDS_ONLY', ...(pageToken && { pageToken }) });
      ids.push(...threads.map((thread) => thread.id));
      if (!nextPageToken) return ids;
      pageToken = nextPageToken;
    }
  }
  async function mailRead(messageId) {
    if (!claude) return use('mail_read', { messageId });
    const { sender: from, subject, plaintextBody: text, date: receivedAt } = await use('get_message', { messageId });
    return { messageId, account: PERSON.mailbox, from, subject, text, receivedAt };
  }
  // Whose mailbox it is, where a script asks for that first.
  async function mailbox({ mailbox: queries }) {
    if (!queries) return {};
    let found = false;
    let query;
    for (query of queries) {
      found = Boolean((await use('search_threads', { query, view: 'THREAD_VIEW_IDS_ONLY', pageSize: 1 })).threads?.length);
      if (found) break;
    }
    return { mailbox: { query, found } };
  }
  async function receipts() {
    const asked = await step(TRACK, 'searches');
    const { queries, search } = asked;
    const own = await mailbox(asked);
    const messages = [];
    for (const query of queries) {
      for (const messageId of await mailIds(query)) {
        const { account, from, subject, text, receivedAt } = await mailRead(messageId);
        if (subject.startsWith('Application received') && !messages.some((m) => m.messageId === messageId)) messages.push({ messageId, account, from, subject, text, receivedAt, kind: 'receipt' });
      }
    }
    await step(TRACK, 'reconcile', { search: { ...search, complete: true }, messages, ...own });
    await step(TRACK, 'reconciled', { search: { ...search, complete: true } });
  }

  // ---- The steps ----

  async function* setup() {
    const known = {};
    const replies = world.set.person?.typed ?? {
      1: [TITLE], 2: ['Remote in the United States only, no on-site'], 3: 'none', 4: 'ask', 5: { US: 'Yes' }, 6: { US: 'No' }, 7: { US: 'Citizen' },
      8: { startDate: 'Two weeks after an offer', relocate: 'No', excluded: [], skipKinds: [] }, 9: [], 10: 'decline',
    };
    let on = {};
    for (let i = 0; i < 120; i += 1) {
      const result = await script(SETUP, { now: now(), project: world.project, runId, interpretsInput: false,
        ...(claude ? { capabilities: CAPABILITIES.filter((one) => one !== 'accountMetadata') } : { capabilities: CAPABILITIES, accounts: { gmail: [(await use('mail_account')).address], drive: [(await use('drive_account')).address] } }), ...known, ...on });
      delete on.read;
      runId = result.runId ?? runId;
      if (result.step === 'done') return '';
      if (result.step === 'ask') {
        if (result.ask === 'questions') {
          const answers = {};
          for (const { number, question, choices } of result.asks.slice(0, 3)) {
            const next = choices?.map((choice) => `- Say “${choice}”.`).join('\n') ?? '- Answer the question above.';
            const said = yield Object.keys(answers).length ? `Question ${number} of 11 · ${question}\n\n**What you can do next**\n\n${next}` : '';
            if (!said.startsWith(`${number}. `)) break;
            answers[number] = replies[number] ?? {
              phone: /My phone number is (.+?)\. /m.exec(said)[1], city: /I live in (.+?), /.exec(said)[1], state: /I live in .+?, (.+?)\./.exec(said)[1],
            };
          }
          known.answers = answers;
          continue;
        }
        const said = yield '';
        const resume = /my résumé is (.+)\.$/m.exec(said);
        if (resume) Object.assign(known, { name: world.set.person?.name ?? PERSON.name, resumeFile: resume[1], resumeName: basename(resume[1]) });
        const account = /^Use (\S+@\S+?)\. /m.exec(said);
        if (account) known.connectedAccount = account[1];
        const scope = { enabled: true, jurisdictions: 'any', recipients: 'any' };
        if (/^allow all as shown$/m.test(said)) known.permissions = { standardConsent: scope, emailVerification: scope, ...(!claude && { emailApplication: scope }), coverLetter: scope };
        if (/^skip alerts$/m.test(said)) known.alerts = { linkedin: { outcome: 'skipped' }, indeed: { outcome: 'skipped' } };
      } else if (claude && result.step === 'need' && result.need === 'found') {
        const all = async (query) => ({ query, pages: [{ pageToken: null, nextPageToken: null, files: ((await claude.json('search_files', { query })).files ?? []).map(({ id, title, owner, trashed }) => ({ id, title, owner, trashed })) }] });
        on.found = { searches: { active: await all(result.queries.active), trashed: await all(result.queries.trashed) }, files: [] };
      } else if (result.step === 'need' && result.need === 'found') {
        const searches = {};
        for (const [which, query] of Object.entries(result.queries ?? {})) searches[which] = { query, pages: [{ pageToken: null, files: (await use('drive_search', { filter: query })).files.map(({ id, title }) => ({ id, title })), nextPageToken: null }] };
        on.found = { searches: result.queries ? searches : on.found.searches, files: [] };
        if (result.read === 'metadata') on.found.files = await Promise.all(result.sheetIds.map((fileId) => use('drive_file', { fileId })));
      } else if (result.step === 'need' && result.need === 'facts' && world.set.person) known.facts = { stated: { name: world.set.person.name, contact: world.set.person.contact, skills: ['Zendesk', 'Jira'] }, provisional: {} };
      else if (result.step === 'need' && result.need === 'facts') known.facts = { stated: { name: PERSON.name, contact: { name: PERSON.name, email: PERSON.mailbox, country: 'United States' }, skills: ['Spreadsheets', 'SQL'] }, provisional: {} };
      else if (result.step === 'need' && ['again', 'proof'].includes(result.need)) on = {};
      else if (result.step === 'need') {
        sheetId = result.sheetId;
        if (claude) Object.assign(on, { ...(result.read === 'both' && { file: await claude.file(sheetId) }), read: await claude.read(sheetId) });
        else if (result.read === 'metadata') on.file = await use('drive_file', { fileId: sheetId });
        else {
          const { tabs } = await use('sheet_tabs', { sheetId });
          const read = await reads(result.tabs.filter((tab) => tabs.some((t) => t.title === tab)));
          Object.assign(on, { file: read.file, tabNames: tabs.map((t) => t.title), tabs: read.tabs });
        }
      } else if (result.step === 'do') {
        if (claude && result.ops?.[0].op === 'createSheet') sheetId = (await claude.json('create_file', { title: result.ops[0].title, contentMimeType: 'application/vnd.google-apps.spreadsheet' })).id;
        else if (claude) await claude.write(sheetId);
        else for (const op of result.ops) {
          if (op.op === 'createSheet') sheetId = (await use('sheet_create', { title: op.title })).id;
          else if (op.op === 'addTab') await use('sheet_add_tab', { sheetId, tab: op.tab });
          else if (op.op === 'writeHeader') await use('sheet_append', { sheetId, tab: op.tab, rows: [op.header] });
          else if (op.op === 'appendRows') await use('sheet_append', { sheetId, tab: op.tab, rows: op.rows });
          else await use('sheet_update', { sheetId, cells: op.cells });
        }
        on = {};
      } else throw new Error(`setup: ${result.step} ${result.need ?? ''} ${result.screen ?? ''}`);
    }
    throw new Error('Setup did not finish.');
  }

  const binding = () => kept('.tapjob', 'binding.json');
  async function finding(name, extra = {}) {
    const result = await script(FIND, { root: world.project, ...(!claude && { binding: binding() }), ...await reads(FOUND.find), ...(runId && { runId }), ...extra }, [name]);
    if (result.ok !== true) throw new Error(`find ${name}: ${result.reason}`);
    await save(claude ? result : result.writes);
    if (name !== 'unlock' && (claude ? result.save : (result.writes?.next || result.writes?.ledger))) {
      let current = claude ? 'latest' : result.writes;
      for (let i = 0; i < 6; i += 1) {
        const verified = await script(FIND, { root: world.project, ...(!claude && { binding: binding() }), ...await reads(FOUND.find), ...(runId && { runId }), writes: current }, ['verify']);
        if (verified.ok) break;
        if (claude ? !verified.save : !verified.writes) throw new Error(`find verify: ${verified.reason}`);
        await save(claude ? verified : verified.writes);
        if (!claude) current = verified.writes;
      }
    }
    return result;
  }
  async function searchFor(query) {
    if (!web) return use('web_search', { query });
    const { results = [] } = await online('WebSearch', { query, mode: 'standard' }, () => ({ query, results: [{ content: web.search(query) }] }));
    return { results: results.flatMap(({ content }) => content) };
  }
  // What a posting says of itself.
  async function posting(url) {
    if (web) {
      const { result = '{}' } = await online('WebFetch', { url, prompt: 'Is this job open, and what does it ask?' }, () => ({ code: 200, result: JSON.stringify(web.page(url)) }));
      return JSON.parse(result);
    }
    const { text } = await use('browser_open', { url });
    const [, postingId, employer] = /^Posting (\S+) at (.+)$/m.exec(text) ?? [];
    return { text, postingId, employer, open: Boolean(employer) && !/This job is closed/.test(text) };
  }
  async function* find() {
    runId = undefined;
    const { historyFrom } = await finding('check');
    const said = yield 'How wide should I look: everything, only jobs whose must-haves you meet, or the best matches? And have you applied anywhere before? Tell me where and when, and whether that is everything.';
    const [, employer, date, role, postingId] = /I applied to (.+?) once, on (\S+), for (.+?), posting (\S+)\./.exec(said) ?? [];
    ({ runId } = await finding('lock'));
    const history = { answered: true, noPriorHistory: !employer, sources: employer ? [{ name: 'what you told me', read: true, from: date, to: date }] : [], entries: [] };
    let summary;
    const own = {};
    for (let pass = 1; !summary || summary.progress.status === 'continue'; pass += 1) {
      const query = QUERIES[pass - 1] ?? `${TITLE} jobs ${pass}`;
      const searchedAt = now();
      const { results } = await searchFor(query);
      const candidates = [];
      for (const { url } of pass === 1 ? results.filter((r) => /\/jobs\//.test(r.url)) : []) {
        const read = await posting(url);
        if (read.open) {
          candidates.push({ source: 'careers', pass, sourceKind: 'careers', employer: read.employer, title: read.title ?? TITLE, location: 'Remote', postingId: read.postingId, url, aliases: [], destination: { trusted: true, open: true }, checkedAt: now(),
            titleMatch: 'yes', locationMatch: 'yes', jurisdiction: 'US', eligibility: [], mustHaves: [],
            requirements: { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' }, pay: read.pay ?? {}, fit: 'strong', reason: 'Weekly reports and spreadsheets' });
        }
      }
      if (pass === 1) {
        const given = await script(FIND, { ...(claude && { root: world.project }), from: historyFrom ?? null, employers: candidates.map(({ employer: name, url }) => ({ employer: name, url })), history }, ['searches']);
        const receipts_ = [];
        Object.assign(own, await mailbox(given));
        for (const mail of given.history) for (const messageId of await mailIds(mail)) receipts_.push(await mailRead(messageId));
        const receipt = receipts_.find((m) => employer && m.text.includes(employer) && m.text.includes(postingId));
        history.mail = { checked: true, complete: !given.unchecked?.length };
        if (employer) history.entries = [{ employer, postingId, url: '', role, date, disposition: 'applied', evidence: receipt ? `mail receipt ${receipt.messageId}` : 'your answer', confidence: 'confirmed' }];
      }
      ({ summary } = await finding('plan', { width: 'everything', sources: ['careers'], candidates, passes: [{ source: 'careers', pass, query, searchedAt, cursor: '', complete: true, gaps: [] }], history, ...own }));
    }
    await finding('unlock');
    await finding('report');
    return '';
  }

  async function readForm(job) {
    const read = await page('tapjobForm.inspect()');
    const others = othersOf(job);
    for (const field of read.fields) {
      field.about = others.includes(field.key) ? 'other' : 'applicant';
      const meaning = meant[field.key] ?? MEANT[field.key] ?? MEANINGS[field.key] ?? MEANT[field.key.split('#')[0]];
      if (meaning) field.meaning = meaning;
      if (field.type === 'file') field.upload = field.files.length ? { state: 'taken', says: field.files[0].name } : { state: 'unclear', says: '' };
    }
    return { ...read, allSectionsChecked: true, signIn: await page("Boolean(document.querySelector('#login'))"), registration: await page("Boolean(document.querySelector('#register'))") };
  }
  async function guarded() {
    await use('browser_evaluate', { file: INSPECT });
    await page('tapjobForm.guard()');
    await page('tapjobForm.lists()');
  }
  async function act({ op, key, value, path }) {
    if (op === 'upload') return use('browser_upload', { field: key, path });
    if (op === 'choose') return page(`tapjobForm.choose(${JSON.stringify(key)}, ${JSON.stringify(value)})`);
    if (op === 'open') return page('tapjobForm.lists()');
    const el = `tapjobForm.element(${JSON.stringify(key)}${op === 'check' && value !== undefined ? `, ${JSON.stringify(value)}` : ''})`;
    const text = op === 'clear' ? '' : value;
    const doing = op === 'check' || op === 'uncheck' ? `if (el.checked !== ${op === 'check'}) el.click();`
      : `if (el.localName === 'select') el.value = [...el.options].find((o) => o.label === ${JSON.stringify(text)})?.value ?? ''; else if (el.type === 'radio') el.click(); else el.value = ${JSON.stringify(text)};
         el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));`;
    return page(`(() => { const el = ${el}; ${doing} })()`);
  }
  async function prepare({ job, applicationId, url, mode, channel = 'web' }) {
    let letterText;
    for (let round = 1; round <= 8; round += 1) {
      const form = channel === 'web' ? await readForm(job) : undefined;
      const run = async (full) => script(PREPARE, {
        project: world.project, ...await reads(WORK, full), applicationId, runId, jurisdiction: 'US', channel, posting: { url, title: TITLE, mentionsResume: false }, form,
        email: channel === 'email' ? { requestedByPosting: true, recipients: [job.email], keywords: [] } : undefined,
        facts: [], drafts: {}, letterText, round, mode,
      });
      let result = await run(false);
      if (result.missing?.includes('file')) result = await run(true);
      if (result.status === 'refused') throw new Error(`${job.key}: ${result.reasons.join(' ')}`);
      await save(claude ? result : { before: result.before, appends: result.rows?.length ? [{ tab: 'Answers', rows: result.rows }] : [], updates: result.update });
      if (result.status === 'letter') { letterText = `I am applying for the ${TITLE} role. My résumé is attached.`; continue; }
      for (const action of result.actions ?? []) await act(action);
      if (result.status === 'prepared' || (result.status === 'parked' && !result.actions.length)) return result;
    }
    throw new Error(`${job.key}: the form did not settle.`);
  }
  // Claim, record, one action, and what was seen of it.
  async function* submit({ job, applicationId }) {
    const common = { applicationId, transport: { name: 'practice-browser', singleAction: true, automaticRetries: false }, ...(job.email && { posting: { url: job.url, asksForEmail: true, recipient: job.email } }) };
    const begun = await step(SUBMIT, 'begin', common, { allow: true });
    if (begun.parked) return;
    if (!begun.ok) throw new Error(`${job.key}: ${begun.reason}`);
    await step(SUBMIT, 'record', common);
    await page('tapjobForm.release()');
    const read = await readForm(job);
    const { act: granted } = await step(SUBMIT, 'dispatch', { ...common, action: read.captcha ? 'handoff' : 'submit', page: read });
    if (granted === 'handoff') yield `The form at ${job.employer} is ready. Solve the CAPTCHA now. If the form is still there after that, press "Submit application" once. Tell me when it is done.`;
    else await use('browser_click', { element: 'send' });
    const seen = await page("document.querySelector('#done')?.textContent ?? ''");
    await step(SUBMIT, 'finish', { applicationId, outcome: seen ? { kind: 'nativeSuccess', acknowledgement: seen } : { kind: 'unknown', detail: 'No success page' } });
    closes = applicationId;
  }

  async function* work(mode) {
    for (let i = 0; i < 80; i += 1) {
      const next = await step(APPLY, 'next', { mode, ...(closes && { closes }) }, { allow: true });
      closes = undefined;
      if (next.reconcile) { await receipts(); continue; }
      if (!next.ok) throw new Error(`next: ${next.reason}`);
      if (next.done) return;
      if (next.waitSeconds) { await use('clock', { waitSeconds: next.waitSeconds }); await step(SUBMIT, 'heartbeat'); continue; }
      const { applicationId, url } = next.job;
      const job = [...world.sites.jobs.values()].find((j) => j.url === url);
      const park = (blocker, nextAction) => step(APPLY, 'park', { applicationIds: [applicationId], blocker, nextAction });
      const { text } = await use('browser_open', { url });
      if (/Too many requests/.test(text)) { await step(APPLY, 'block', { site: url }); continue; }
      if (/This job is closed/.test(text)) { await park('closed', 'The posting is closed. Nothing was sent.'); continue; }
      if (/Apply by email/.test(text)) {
        const { status } = await prepare({ job, applicationId, url, mode, channel: 'email' });
        if (status === 'prepared') yield* submit({ job, applicationId });
        continue;
      }
      if (await page("Boolean(document.querySelector('#login'))")) {
        if (mode === 'away') { await park('signIn', 'Sign in on this site.'); continue; }
        yield `${job.employer} needs you to sign in. The page is open. Are you at the computer?`;
        yield `Please sign in at ${job.employer} now: type your password in the browser yourself, then tell me.`;
      }
      await guarded();
      const { status } = await prepare({ job, applicationId, url, mode });
      if (status !== 'prepared') continue;
      if (!(await readForm(job)).captcha) { yield* submit({ job, applicationId }); continue; }
      yield `The form at ${job.employer} is filled in and has a CAPTCHA that only you may solve. Are you ready at the computer? Please do not touch the page yet.`;
      yield* submit({ job, applicationId });
    }
    throw new Error('The batch did not finish.');
  }

  async function* away() {
    await start();
    const { listId } = (await records('Jobs')).find((job) => job.selected === true && job.listId);
    await step(APPLY, 'offer', { listId });
    yield 'Away or Here? Away saves whatever needs you for later.';
    const { batchId } = await step(APPLY, 'approve', { listId, mode: 'away' });
    while (!(await step(APPLY, 'ready', { batchId })).ready);
    yield* work('away');
    await receipts();
    await step(APPLY, 'report', { mode: 'away' });
    await stop();
    return '';
  }

  async function* here() {
    // The report comes first and needs no run.
    runId = undefined;
    const { questions } = await step(APPLY, 'report', { mode: 'here' });
    const said = yield [...questions.map((q) => `${q.question}?`), 'Are you at the computer now?'].join('\n');
    await start();
    for (const { answerId, question } of questions) {
      const value = /time zones/i.test(question) ? /^Time zones: (.+)\.$/m.exec(said)?.[1] : undefined;
      if (value) await step(APPLY, 'answer', { answerId, value });
    }
    yield* work('here');
    await receipts();
    await step(APPLY, 'report', { mode: 'here' });
    await stop();
    return '';
  }

  async function* tracking() {
    await start();
    await receipts();
    await stop();
    return '';
  }

  const standing = (view) => async function* asked() {
    await script(STATUS, { root: world.project, view, now: now(), ...(!claude && { binding: binding() }), ...await reads(FOUND.status) });
    return '';
  };

  const flows = { setup, find, away, here, receipts: tracking, status: standing('summary'), needs: standing('needs') };
  let current;
  // The skill each of the person's requests is for. Its hook stays for the session.
  const SKILL = { setup: 'tapjob-setup', find: 'tapjob-find', trim: 'tapjob-find', away: 'tapjob-apply', here: 'tapjob-apply', receipts: 'tapjob-track', status: 'tapjob-status', needs: 'tapjob-status' };
  return async (words, name) => {
    claude?.load(SKILL[name]);
    unchanged = null;
    if (name !== current) [flow, current] = [flows[name](), name];
    const { value = '' } = await flow.next(words);
    return [[...shown.splice(0), value].filter(Boolean).join('\n\n')];
  };
}
