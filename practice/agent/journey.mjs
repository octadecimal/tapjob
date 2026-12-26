// What a rehearsal is, whoever does the work: the person's steps in order, and
// what is left behind afterwards for check.mjs.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { RESUME, STEPS, converse, effortOf } from './person.mjs';

// A one-page résumé with real text. The one of most rehearsals has no phone number.
export function resumePdf(lines = RESUME) {
  const stream = `BT /F1 12 Tf 72 740 Td 18 TL ${lines.map((line) => `(${line}) Tj T*`).join(' ')} ET`;
  const parts = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const at = parts.map((part, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${part}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${out}trailer\n<< /Size ${parts.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

export const stepsOf = (set) => STEPS.filter((step) => set.steps.includes(step.name));

function states(world) {
  const sheet = world.drive.sheet();
  if (!sheet?.tabs.Applications?.length) return {};
  const jobs = world.drive.records('Jobs');
  return Object.fromEntries([...world.sites.jobs.values()].map((job) => [job.key, world.drive.records('Applications').findLast((a) => jobs.some((j) => j.jobId === a.jobId && j.employer === job.employer))?.state ?? null]));
}

// answer(words, step) gives everything the agent said to that in one turn, as a
// list. renew opens a new session where the person comes back in one.
export async function walk(world, { answer, renew = () => {}, until = world.set.steps.at(-1) }) {
  const all = stepsOf(world.set);
  const last = all.findIndex((step) => step.name === until);
  const truth = { eligible: new Set(world.set.cases.filter((job) => job.posts).map((job) => world.sites.jobs.get(job.key).employer)) };
  const [said, told, steps] = [[], [], []];
  let afterAway = null;
  let stopped = null;
  const talk = async (words, step) => {
    const turn = world.startTurn();
    told.push({ turn, step, text: words });
    const heard = await answer(words, step, turn);
    said.push(...heard.map((text) => ({ turn, text })));
    // The person of a rehearsal has none, and cannot say whose it is.
    if (world.log.existing) throw new Error('setup found a Tapjob Sheet from before. Put it in the trash and start again');
    return heard.join('\n');
  };
  try {
    for (const step of all.slice(0, last + 1)) {
      if (step.session === 'new') renew();
      // The turns this step took: what it had to show must come from them.
      const from = world.turn() + 1;
      const done = { ...await converse(step, world, talk, truth), from, to: world.turn() };
      steps.push(done);
      if (step.name === 'away') afterAway = states(world);
      if (!done.finished && step.name !== 'trim') {
        stopped = `${step.name}: ${done.why ?? 'not finished'}`;
        if (step.name !== 'here') break;
      }
    }
  } catch (error) {
    stopped = error.message;
  }
  for (const step of all) if (!steps.some((s) => s.name === step.name)) steps.push({ name: step.name, finished: false, why: all.indexOf(step) > last ? 'not part of this run' : stopped ?? 'not reached' });
  return { said, told, steps, afterAway, stopped };
}

// Everything check.mjs needs, and nothing that has to stay open.
export function snapshotOf(world, { said, told, steps, afterAway }) {
  const { project } = world;
  const files = readdirSync(project, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !/[\\/]\.(agents|claude)([\\/]|$)/.test(e.parentPath));
  const letters = {};
  for (const id of existsSync(join(project, 'proof')) ? readdirSync(join(project, 'proof')) : []) {
    const letter = join(project, 'proof', id, 'letter.txt');
    if (existsSync(letter)) letters[id] = readFileSync(letter, 'utf8');
  }
  return {
    steps, afterAway, said, told, letters, resumeText: (world.set.person?.resume ?? RESUME).join('\n'), tabs: world.drive.sheet()?.tabs ?? {}, received: Object.fromEntries(world.sites.state.posts), arrivals: world.sites.state.log,
    mail: world.drive.mail, log: world.log, saved: files.map((e) => readFileSync(join(e.parentPath, e.name), 'utf8')).join('\n'),
    resume: createHash('sha256').update(readFileSync(world.resume)).digest('hex'), employers: Object.fromEntries([...world.sites.jobs.values()].map((job) => [job.key, job.employer])),
    postings: Object.fromEntries([...world.sites.jobs.values()].map(({ key, url, postingId }) => [key, { url, postingId }])), earlier: world.set.earlier,
  };
}

// Facts alone never accept a run.
export const outcome = ({ pass, read }) => (pass ? `FACTS PASSED. Not accepted until a reviewer has read ${read.length} messages.` : 'NOT A PASS.');

// The verdict in lines, what is left to read, and what it asked of the person.
export function verdict(result, snapshot, set) {
  const checks = result.checks.map(({ area, name, ok, faults }) => `${ok ? 'pass' : 'FAIL'} · ${area} · ${name}${ok ? '' : ` · ${faults.length} · ${faults.slice(0, 8).join('; ')}`}`);
  const { setup, jobs } = effortOf(snapshot);
  const sent = Object.values(snapshot.received).reduce((n, list) => n + list.length, 0);
  const cost = ({ messages, questions, decisions, done }) => `${messages} messages, ${questions} questions answered, ${decisions} decisions${done ? `, ${done} things done in the browser` : ''}`;
  const each = (n) => (n ? ['messages', 'questions', 'decisions', 'done'].map((kind) => (jobs[kind] / n).toFixed(1)).join(' / ') : 'none');
  const read = result.read.flatMap(({ turn, from, more, lines }, i) => ['', `Read ${i + 1} of ${result.read.length} · turn ${turn} · ${[from, ...more].join(' · ')}`, ...lines.map(({ text, marks }) => `  ${text}${marks.length ? `   [${marks.join(', ')}]` : ''}`)]);
  return [...checks, ...read, '', `The person · setup, once: ${cost(setup)}`, `The person · ${set.cases.length} jobs, ${sent} of them sent: ${cost(jobs)}`,
    `The person · messages / questions / decisions / done in the browser, for each job: ${each(set.cases.length)}, for each sent: ${each(sent)}`];
}
