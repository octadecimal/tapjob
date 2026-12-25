// Takes one real form through preparing and writes down how it went. Whoever runs the
// trial is the agent of the skill: they look at the page and say what each field means,
// whom it is about and what became of a file. This runs the steps between.
//
//   node practice/forms/trial.mjs <folder> <port of forms.mjs> <name>
//   node practice/forms/trial.mjs <folder> count
//
// <folder>/trial/<name>.json holds what they said: { applicationId, posting, facts?,
// drafts?, form: { allSectionsChecked, ... }, fields: { key: 'email' or { meaning, about,
// opens, ... } }, add?: [field], uploads?: { key: { state, says, pageSays? } } }.
// A plain word says that the field is about the applicant. The browser is cut off, so no
// file arrives anywhere: an upload is `refused`, `working` or `unclear`, never `taken`.
// What the page itself claims goes in `pageSays`.
//
// Beside it come <name>-run.json, the readings and answers, and <name>-sheet.json, to
// compare with the screenshots by hand: see the README.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDesk } from './desk.mjs';

const PREPARE = 'tapjob-apply/prepare/cli.mjs';
const SUBMIT = 'tapjob-apply/submit/scripts/submit.mjs';
const FATES = ['refused', 'working', 'unclear'];
const STEPS = 20;

// The reading with what was said of it.
export function joined({ lists, ...reading }, notes) {
  const said = (key) => { const one = notes.fields?.[key]; return typeof one === 'string' ? { meaning: one, about: 'applicant' } : one; };
  const read = new Set(reading.fields.map((f) => f.key));
  const fields = [...reading.fields, ...(notes.add ?? []).filter((f) => !read.has(f.key))].map((f) => {
    const { state, says = '' } = notes.uploads?.[f.key] ?? {};
    return { ...f, ...said(f.key), ...(state !== undefined && { upload: { state, says } }) };
  });
  const wrong = fields.find((f) => f.upload && !FATES.includes(f.upload.state)) ?? Object.entries(notes.uploads ?? {}).map(([key, { state }]) => ({ key, state })).find(({ state }) => !FATES.includes(state));
  if (wrong) throw new Error(`"${wrong.key}": nothing leaves a browser that is cut off, so its upload is ${FATES.join(', ')}. What the page says goes in pageSays.`);
  if (typeof notes.form?.allSectionsChecked !== 'boolean') throw new Error('Say in form.allSectionsChecked whether every section was read.');
  return { ...reading, ...notes.form, ...(lists !== 'read' && { allSectionsChecked: false }), fields };
}

// Goes on until the form is done, or until somebody has to look. Give back what it
// returned to go on from there.
export async function runTrial({ forms, step, notes, name, saved, pause = () => new Promise((done) => setTimeout(done, 30000)) }) {
  // One that ended is prepared again, once the person answered what it asked.
  const run = { ...saved, name, steps: [...saved?.steps ?? []], shots: [...saved?.shots ?? []], round: (!saved?.ended && saved?.round) || 1, needs: '', ended: '' };
  const shot = async (when) => run.shots.push({ when, step: run.steps.length, path: (await forms.shot({ name: `${name}-${run.shots.length + 1}-${when}` })).path });
  if (!run.shots.length) await shot('empty');
  for (let i = 0; i < STEPS; i += 1) {
    const reading = await forms.read();
    const form = joined(reading, notes);
    const answer = await step(PREPARE, { applicationId: notes.applicationId, jurisdiction: 'US', channel: 'web', mode: 'away', posting: notes.posting, form, facts: notes.facts ?? [], drafts: notes.drafts ?? {}, round: run.round });
    const { status, reasons, report, actions } = answer;
    const one = { round: run.round, at: new Date().toISOString(), form, status, reasons, report, actions, asked: (answer.append ?? []).flatMap(({ records }) => records).filter(({ value }) => value === '').map(({ question, choices, scope }) => ({ question, choices, field: scope.field })) };
    run.steps.push(one);
    if (status === 'refused' || status === 'letter') return { ...run, needs: reasons.join(' ') };
    if (status === 'wait') { await pause(); continue; }
    if (!actions.length) { await shot('end'); return { ...run, ended: status }; }
    const files = actions.filter(({ op }) => op === 'upload').map(({ key }) => key);
    if (files.length) await shot('before-file');
    one.filled = await forms.fill({ actions });
    run.round += 1;
    if (files.length) {
      await shot('with-file');
      return { ...run, needs: `Look at the page and say in uploads what became of the file on: ${files.join(', ')}` };
    }
  }
  return { ...run, needs: `It is not done after ${STEPS} steps.` };
}

const kindOf = (f) => [f.drawn && `drawn ${f.drawn}`, f.type, f.several && 'several'].filter(Boolean).join(', ');
const hiddenOf = (f) => (f.visible !== false ? '' : f.look ? 'look' : f.waits || 'hidden');
const valueOf = (f) => (f.type === 'checkbox' ? f.checked : f.type === 'file' ? (f.files ?? []).map((one) => one.name) : f.secret ? '(secret)' : f.values ?? f.value ?? '');

// What to compare with the screenshots. `null` is what nobody has judged yet:
//   fields[].seen      'same', or what a person sees instead of any part of `read`
//   questions[].needless, stops[].right, outcome.right   true or false
//   missed             a line for each field the reading lacks
// What was judged before is kept, also of a form that went on since.
export function sheetOf(run, notes = {}, old = {}) {
  const file = run.steps.findIndex(({ actions }) => actions?.some(({ op }) => op === 'upload'));
  const known = new Map();
  run.steps.forEach(({ form }, i) => { for (const f of form.fields) known.set(f.key, { first: known.get(f.key)?.first ?? i, f }); });
  const fields = [...known.values()].map(({ first, f }) => ({
    key: f.key, meaning: f.meaning ?? '', about: f.about ?? '', since: first === 0 ? 'start' : file >= 0 && first > file ? 'file' : 'answers',
    read: { label: f.label, required: f.required, kind: kindOf(f), choices: f.secret ? [] : f.options ?? [], hidden: hiddenOf(f), value: valueOf(f) },
  }));
  const last = run.steps.at(-1);
  const before = new Set(run.steps.slice(0, file + 1).flatMap(({ reasons }) => reasons));
  // As good as prepared: all was settled, and only a file was left to give.
  const ready = file >= 0 && run.steps[file].form.allSectionsChecked === true;
  const uploads = [...known.values()].filter(({ f }) => f.type === 'file').map(({ f }) => {
    const beside = (step) => step?.form.fields.find(({ key }) => key === f.key)?.beside ?? [];
    return { key: f.key, label: f.label, before: beside(run.steps[Math.max(file, 0)]), after: file < 0 ? [] : beside(run.steps[file + 1]), said: notes.uploads?.[f.key]?.state ?? '', pageSays: notes.uploads?.[f.key]?.pageSays ?? '' };
  });
  // What the page says since, wherever it stands.
  const shows = (step) => (step?.form.shows ?? []).flat();
  const was = new Set(shows(run.steps[file]));
  const kept = (list, name, by) => (old[list] ?? []).find((one) => one[by] === name);
  return {
    name: run.name, system: notes.system ?? '',
    first: {
      uploads, newLines: file < 0 ? [] : shows(run.steps[file + 1]).filter((line) => !was.has(line)), hidden: fields.filter((f) => f.read.hidden).map(({ key, read }) => ({ key, label: read.label, required: read.required, why: read.hidden })),
      phones: [...known.values()].filter(({ f }) => f.code !== undefined || f.dial || f.codeKey || /^phone/.test(f.meaning ?? '')).map(({ f }) => ({ key: f.key, code: f.code ?? null, dial: f.dial === true, codeKey: f.codeKey ?? null })),
      afterFile: fields.filter(({ since }) => since === 'file').length,
    },
    fields: fields.map((f) => ({ ...f, seen: kept('fields', f.key, 'key')?.seen ?? null })),
    missed: old.missed ?? [],
    questions: [...new Map(run.steps.flatMap(({ asked }) => asked).map((one) => [one.question, one])).values()].map((one) => ({ ...one, needless: kept('questions', one.question, 'question')?.needless ?? null })),
    stops: [...new Set(run.steps.filter(({ status, actions }) => status === 'parked' && !actions.length).flatMap(({ reasons }) => reasons))].map((reason) => ({ reason, afterFile: file >= 0 && !before.has(reason), right: kept('stops', reason, 'reason')?.right ?? null })),
    outcome: { status: last.status, readyBeforeFile: ready, right: old.outcome?.right ?? null },
  };
}

// The totals of all sheets, and what is still to judge.
export function count(sheets) {
  const total = (list, test = () => true) => sheets.reduce((sum, sheet) => sum + sheet[list].filter(test).length, 0);
  const differs = (part) => total('fields', ({ seen }) => seen && seen !== 'same' && part in seen);
  const ready = sheets.filter(({ outcome }) => outcome.status === 'prepared' || outcome.readyBeforeFile);
  return {
    forms: sheets.length, fields: total('fields'), missed: total('missed'),
    differs: Object.fromEntries(['label', 'required', 'kind', 'choices', 'value'].map((part) => [part, differs(part)])),
    wronglyHidden: total('fields', ({ read, seen }) => read.hidden && seen && seen !== 'same' && seen.hidden === ''),
    questions: total('questions'), needless: total('questions', ({ needless }) => needless === true),
    stops: total('stops', ({ afterFile }) => !afterFile), wrongStops: total('stops', ({ right }) => right === false),
    ready: ready.length, wronglyReady: ready.filter(({ outcome }) => outcome.right === false).length,
    withMoreAfterFile: sheets.filter(({ first }) => first.afterFile > 0).length,
    toJudge: total('fields', ({ seen }) => seen === null) + total('questions', ({ needless }) => needless === null) + total('stops', ({ right }) => right === null) + sheets.filter(({ outcome }) => outcome.right === null).length,
  };
}

const parse = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined);

// Runs what the notes allow with the saved desk, and leaves the run and its sheet there.
export async function trialStep(base, forms, name) {
  const folder = join(base, 'trial');
  mkdirSync(folder, { recursive: true });
  const at = (part) => join(folder, `${name}${part}.json`);
  const notes = parse(at(''));
  if (!notes) throw new Error(`Say first what the form asks, in ${at('')}`);
  const desk = openDesk(base);
  const { runId, reason } = await desk.step(SUBMIT, { step: 'start' });
  if (!runId) throw new Error(`The desk did not start a run: ${reason}`);
  let run;
  try {
    run = await runTrial({ forms, notes, name, saved: parse(at('-run')), step: (path, input) => desk.step(path, { runId, ...input }) });
  } finally {
    // Looking at a page may take longer than a lock lasts.
    for (const step of ['stop', 'stopped']) await desk.step(SUBMIT, { step, runId });
  }
  writeFileSync(at('-run'), JSON.stringify(run, null, 1));
  writeFileSync(at('-sheet'), JSON.stringify(sheetOf(run, notes, parse(at('-sheet'))), null, 1));
  return run;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , folder, port, name] = process.argv;
  const base = resolve(folder);
  if (port === 'count') {
    const sheets = readdirSync(join(base, 'trial')).filter((one) => one.endsWith('-sheet.json')).map((one) => parse(join(base, 'trial', one)));
    console.log(JSON.stringify(count(sheets), null, 1));
  } else {
    const forms = Object.fromEntries(['read', 'fill', 'shot'].map((command) => [command, async (input = {}) => {
      const answer = await (await fetch(`http://127.0.0.1:${port}/${command}`, { method: 'POST', body: JSON.stringify(input) })).json();
      if (answer.error) throw new Error(answer.error);
      return answer;
    }]));
    const { steps, needs, ended, shots } = await trialStep(base, forms, name);
    for (const { round, status, reasons, asked, filled } of steps) console.log(round, status, reasons.join(' | '), asked.map(({ question }) => `? ${question}`).join(' '), (filled?.done ?? []).filter(({ result }) => !['done', 'chosen'].includes(result)).map(({ key, result }) => `${key}: ${result}`).join('; '));
    console.log(ended ? `Ended: ${ended}` : `Needs: ${needs}`, shots.map(({ path }) => path).join(' '));
  }
}
