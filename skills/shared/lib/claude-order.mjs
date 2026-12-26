// Whether a read of the Sheet in Claude Code came after every write of it. The calls of
// one message, or of two agents, may overlap, and a read from before a write looks like
// any other. So the hook leaves marks in .tapjob/reads/ before and after each call:
//
//   <name>.writing   a write is about to be made: { sheetId, at }
//   <name>.wrote     it is over
//   <name>.began     a read is about to be made: { writes }, the writes that were over then
//
// A read counts only if every write there is by now is in that list. No clock decides it,
// but for a write that never says it is over: one the person refused, or a lost answer.
// Google gives up on a request after three minutes, so after that it is over too.
import { mkdirSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { claim, folderOf, isPlain, mark, staysInside } from './claude-files.mjs';
import { whileHeld } from './local-lock.mjs';

export const WRITE_MINUTES = 3;
const ID = /^[\w-]{1,100}$/;
export const callName = (session, id) => (typeof session === 'string' && session && ID.test(id ?? '') ? `${mark(session)}-${id}` : null);

function put(project, file, value) {
  mkdirSync(folderOf(project), { recursive: true });
  if (!staysInside(project)) throw new Error('linked');
  claim(join(folderOf(project), file), JSON.stringify(value));
}
function look(project, file) {
  try {
    const path = join(folderOf(project), file);
    return isPlain(path) ? JSON.parse(whileHeld(() => readFileSync(path, 'utf8'))) : null;
  } catch {
    return null;
  }
}
// The writes of this Sheet: { name, left }, left being the minutes until it is surely
// over, 0 once it is. One whose mark cannot be read counts as just begun.
function writesOf(project, sheetId, now) {
  if (!existsSync(folderOf(project))) return [];
  const files = new Set(readdirSync(folderOf(project)));
  return [...files].filter((file) => file.endsWith('.writing')).flatMap((file) => {
    const name = file.slice(0, -8);
    const said = look(project, file);
    if (said && said.sheetId !== sheetId) return [];
    const minutes = (Date.parse(now) - Date.parse(said?.at)) / 60000;
    return [{ name, left: files.has(`${name}.wrote`) || minutes >= WRITE_MINUTES ? 0 : Math.ceil(Math.min(WRITE_MINUTES, WRITE_MINUTES - minutes)) || WRITE_MINUTES }];
  });
}

export const writeBegins = (project, name, { sheetId, now }) => put(project, `${name}.writing`, { sheetId, at: now });
export const writeEnds = (project, name) => { if (isPlain(join(folderOf(project), `${name}.writing`))) put(project, `${name}.wrote`, {}); };
export const readBegins = (project, name, { sheetId, now }) => put(project, `${name}.began`, { writes: writesOf(project, sheetId, now).filter(({ left }) => !left).map((write) => write.name) });
// The writes that this read may have missed, as `writesOf` gives them.
export function unseen(project, name, { sheetId, now }) {
  const before = look(project, `${name}.began`)?.writes ?? [];
  return writesOf(project, sheetId, now).filter((write) => !before.includes(write.name));
}
