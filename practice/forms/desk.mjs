// The practice desk of the trials: the skills installed the way a member gets
// them, an invented person, and a Sheet that is one local file. It moves rows
// between that Sheet and the scripts, as an agent's program would.
//
//   node practice/forms/desk.mjs <folder> new
//   node practice/forms/desk.mjs <folder> <script> [command] < step.json
//
// The second form adds the account, file and tabs, runs the installed script,
// saves what it asks for and prints the rest of its answer. No script here can
// reach another machine (../apply/guard.mjs).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { searched } from '../../skills/shared/practice/connector.mjs';
import { practiceEnv } from '../apply/env.mjs';
import { connected, install } from '../apply/rehearsal.mjs';
import { PERSON, REPLIES, resumePdf } from './person.mjs';

const GUARD = pathToFileURL(fileURLToPath(new URL('../apply/guard.mjs', import.meta.url))).href;
const FIND_TABS = ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies'];
const CAPABILITIES = ['accountMetadata', 'fileMetadata', 'findFiles', 'createSheet', 'addTab', 'readRows', 'appendRows', 'updateCells'];

export function openDesk(base) {
  const [project, home, saved] = [join(base, 'project'), join(base, 'home'), join(base, 'sheet.json')];
  const drive = connected();
  if (existsSync(saved)) drive.files.push(...JSON.parse(readFileSync(saved, 'utf8')));
  const save = () => {
    writeFileSync(`${saved}.tmp`, JSON.stringify(drive.files));
    renameSync(`${saved}.tmp`, saved);
  };
  const run = (path, input, args = []) => new Promise((done, failed) => {
    const child = spawn(process.execPath, ['--import', GUARD, join(project, '.agents', 'skills', path), ...args], { env: practiceEnv(process.env, home), windowsHide: true });
    let out = '';
    let errors = '';
    child.stdout.on('data', (data) => { out += data; });
    child.stderr.on('data', (data) => { errors += data; });
    child.on('error', failed);
    child.on('close', () => {
      try { done(JSON.parse(out)); } catch { if (path.endsWith('status.mjs') && out) done({ screen: out }); else failed(new Error(`${path} did not answer: ${errors}`)); }
    });
    child.stdin.end(JSON.stringify(input));
  });
  const reads = (tabs) => ({ accounts: [PERSON.mailbox], file: drive.meta(drive.sheet()), tabs: drive.pages(tabs) });
  return {
    base, project, home, drive, save, run, reads,
    // One step: what the Sheet holds goes in, and what is to be saved is saved.
    async step(path, input = {}, args = []) {
      const binding = JSON.parse(readFileSync(join(project, '.tapjob', 'binding.json'), 'utf8'));
      const answer = await run(path, { root: project, project, binding, ...reads(path.startsWith('tapjob-find') ? FIND_TABS : undefined), ...input }, args);
      for (const { tab, values, rows } of [...(answer.appends ?? []), ...(answer.writes?.appends ?? [])]) drive.append(tab, rows ?? [values]);
      if (path.endsWith('cli.mjs')) drive.append('Answers', answer.rows ?? []);
      drive.set([...(answer.updates ?? []), ...(answer.update ?? []), ...(answer.writes?.updates ?? [])]);
      save();
      return answer;
    },
  };
}

// Setup as the skill describes it, with the person's answers given up front.
export async function newDesk(base) {
  mkdirSync(join(base, 'home'), { recursive: true });
  install(base, practiceEnv(process.env, join(base, 'home')));
  const resumeFile = join(base, 'resume.pdf');
  writeFileSync(resumeFile, resumePdf());
  const desk = openDesk(base);
  const { drive } = desk;
  let known = {};
  let runId;
  for (let i = 0; i < 80; i += 1) {
    const sheet = drive.sheet();
    const result = await desk.run('tapjob-setup/scripts/setup.mjs', {
      project: desk.project, runId, capabilities: CAPABILITIES, interpretsInput: false, accounts: { gmail: [PERSON.mailbox], drive: [PERSON.mailbox] },
      name: PERSON.name, resumeFile, facts: { stated: { name: PERSON.name, location: PERSON.location }, provisional: {} }, timeZone: 'America/New_York', ...REPLIES, ...known,
    });
    runId = result.runId;
    if (result.step === 'done') {
      desk.save();
      return desk;
    }
    if (result.need === 'found') known.found = searched(drive.files, result.queries);
    else if (result.step === 'need') known = { ...known, ...desk.reads(), accounts: undefined, tabNames: Object.keys(sheet.tabs) };
    else if (result.step === 'do') {
      for (const op of result.ops) {
        if (op.op === 'createSheet') drive.files.push({ id: 'sheet-trial', title: op.title, owner: PERSON.mailbox, sharedWith: [], trashed: false, tabs: {} });
        else if (op.op === 'addTab') drive.sheet().tabs[op.tab] ??= [];
        else if (op.op === 'writeHeader') drive.sheet().tabs[op.tab][0] = [...op.header];
        else if (op.op === 'appendRows') drive.append(op.tab, op.rows);
        else drive.set(op.cells);
      }
      known = {};
    } else throw new Error(result.screen);
    delete known.accounts;
  }
  throw new Error('Setup did not finish.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , base, script, ...args] = process.argv;
  if (script === 'new') {
    await newDesk(resolve(base));
    console.log('The desk is ready.');
  } else {
    const { appends, updates, update, writes, append, rows, ...answer } = await openDesk(resolve(base)).step(script, JSON.parse(readFileSync(0, 'utf8') || '{}'), args);
    console.log(JSON.stringify(answer, null, 1));
  }
}
