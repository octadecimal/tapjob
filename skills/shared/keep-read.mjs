// The hook of the Tapjob skills in Claude Code, for the Google Sheet of this project
// alone. Anything else it leaves as it is. It opens no connection.
//
//   before a read   adds what such a read always asks for, and notes which writes were over
//   after a read    keeps the answer for the Tapjob scripts instead of showing it. What it
//                   cannot make sense of may hold rows and is not shown (lib/claude-reads.mjs)
//   before a write  puts there what the last script wants saved (lib/claude-saves.mjs)
//   after a write   notes that it is over (lib/claude-order.mjs)
//   before and after Drive is asked about the file: keeps its answer for the scripts
import { readFileSync } from 'node:fs';
import { sheetsOf } from './lib/claude-files.mjs';
import { fillRead, keepRead, SHEETS_READ, withheld } from './lib/claude-reads.mjs';
import { askFile, endWrite, FILE_READS, fillWrite, keepFile, refuseWrite, SAVE, SHEETS_WRITE } from './lib/claude-saves.mjs';
import { lockErrorReason, resolveLockRoot } from './lib/local-lock.mjs';
import { isObject } from './lib/values.mjs';

// Without grid data or fields Google answers with properties alone.
const nonRowRead = (input) => isObject(input) && input.includeGridData !== true
  && Array.isArray(input.fields ?? []) && (input.fields ?? []).every((field) => /^sheets\.properties(\.|$)/.test(field));

let answer;
let event;
try {
  event = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  if (!isObject(event)) answer = withheld('Claude Code did not say what was read.');
  else {
    const project = process.env.CLAUDE_PROJECT_DIR || event.cwd;
    const resolved = resolveLockRoot(project);
    if (!resolved.ok) {
      if (event.hook_event_name === 'PreToolUse') {
        answer = JSON.stringify(event.tool_input ?? null).includes(SAVE) ? refuseWrite(resolved.reason) : null;
      } else if (event.hook_event_name === 'PostToolUse' && event.tool_name === SHEETS_READ) {
        const sheets = resolved.project ? sheetsOf(resolved.project) : null;
        answer = nonRowRead(event.tool_input) || (sheets && !sheets.includes(event.tool_input?.spreadsheetId)) ? null : withheld(resolved.reason);
      } else {
        answer = null;
      }
    } else {
      const options = { project: resolved.project, lockRoot: resolved.lockRoot };
      if (event.hook_event_name === 'PreToolUse') answer = { [SHEETS_READ]: fillRead, [SHEETS_WRITE]: fillWrite, [FILE_READS[0]]: askFile, [FILE_READS[1]]: askFile }[event.tool_name]?.(event, options);
      else if (event.tool_name === SHEETS_WRITE) answer = endWrite(event, options);
      else answer = FILE_READS.includes(event.tool_name) ? keepFile(event, options) : keepRead(event, options);
    }
  }
} catch (error) {
  const why = lockErrorReason(error) ?? `the hook failed (${error.code ?? error.name}).`;
  if (event?.hook_event_name !== 'PreToolUse') answer = [...FILE_READS, SHEETS_WRITE].includes(event?.tool_name) ? null : withheld(why);
  else answer = JSON.stringify(event.tool_input ?? null).includes(SAVE) ? refuseWrite(why) : null;
}
if (answer) process.stdout.write(JSON.stringify(answer));
