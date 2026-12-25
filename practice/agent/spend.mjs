// What a rehearsal used: rounds with the model, the context sent with each, and
// calls by kind. Every round sends the whole context again, so rounds times context
// is the cost. Taken from the agent's own events. It decides nothing about a pass.

// The release run of December 25, 2026, and at most half of it as the target.
export const FIRST = { rounds: 454, context: 33_477_000 };
const TARGET = 0.5;

const KINDS = [
  [/^(Read|Skill)$/, 'instructions'], [/^(sheet_read|get_spreadsheet)$/, 'Sheet reads'], [/^(sheet_(create|add_tab|append|update|batch_update)|create_file|update_spreadsheet)$/, 'Sheet writes'],
  [/^(sheet_tabs|drive_|mail_account$|search_files$|get_file_)/, 'account and file checks'], [/^(web_search|WebSearch)$/, 'web searches'], [/^WebFetch$/, 'web pages'], [/^run_script$/, 'scripts'], [/^browser_/, 'browser'], [/^(mail_|search_threads$|get_(thread|message)$)/, 'mail'],
];
export const kindOf = (name) => {
  const own = name.replace(/^mcp__.+?__/, '');
  return KINDS.find(([words]) => words.test(own))?.[1] ?? own;
};
const PHASES = { setup: 'setup', find: 'find', trim: 'find', away: 'apply', here: 'apply' };
// What is written only to point at an earlier result. A client that runs code does
// that by program. One that cannot writes the cells themselves.
const POINTS = /\{[^{}]*"\$result":[^{}]*\}/g;

// What the agent would write out if it could not pass results along.
export function byHand(calls) {
  const size = (kind) => calls.filter((c) => c.by !== 'harness' && kindOf(c.name) === kind).reduce((n, c) => n + (c.size ?? 0), 0);
  return { scripts: size('scripts'), writes: size('Sheet writes') };
}
// The calls inside one that makes several, and the rounds they would take by
// themselves: the write, the reads side by side, and the script.
const inside = (name, input) => (/(^|__)calls_together$/.test(name) && Array.isArray(input?.calls) ? input.calls.map((c) => ({ name: String(c?.tool), input: c?.input })) : null);
const stagesOf = (calls) => new Set(calls.map(({ name }) => (['scripts', 'Sheet writes'].includes(kindOf(name)) ? kindOf(name) : 'reads'))).size;

// turns: [{ step, events }], as each turn's session gave them.
export function spendOf(turns) {
  const none = () => ({ rounds: 0, context: 0, calls: 0 });
  const seen = { all: none(), phases: {}, kinds: {}, guides: {}, typed: { scripts: 0, writes: 0, pointing: 0 }, compactions: 0, harness: { calls: 0, stoodFor: 0, rounds: 0, context: 0 } };
  for (const { step, events } of turns) {
    const phase = (seen.phases[PHASES[step] ?? 'afterwards'] ??= none());
    // One message comes as several events, each with the same or a later count.
    const rounds = new Map();
    const spared = new Map();
    for (const event of events) {
      if (event.type === 'system' && event.subtype === 'compact_boundary') seen.compactions += 1;
      if (event.type !== 'assistant' || event.message.model === '<synthetic>') continue;
      const { id, usage, content = [] } = event.message;
      if (usage) rounds.set(id, usage);
      for (const { name, input } of content.filter(({ type }) => type === 'tool_use').flatMap((use) => {
        const calls = inside(use.name, use.input);
        if (!calls) return [use];
        seen.harness.calls += 1;
        seen.harness.stoodFor += calls.length;
        // Side by side in one message, they would share their rounds too.
        spared.set(id, Math.max(spared.get(id) ?? 0, stagesOf(calls) - 1));
        return calls;
      })) {
        const kind = kindOf(name);
        for (const sum of [seen.all, phase]) sum.calls += 1;
        seen.kinds[kind] = (seen.kinds[kind] ?? 0) + 1;
        const text = JSON.stringify(input ?? {});
        if (kind === 'scripts') seen.typed.scripts += text.length;
        if (kind === 'Sheet writes') seen.typed.writes += text.length;
        if (kind === 'scripts' || kind === 'Sheet writes') seen.typed.pointing += (text.match(POINTS) ?? []).join('').length;
        if (name === 'Read' && input?.file_path) {
          const file = input.file_path.replace(/\\/g, '/').split('/').slice(-2).join('/');
          seen.guides[file] = (seen.guides[file] ?? 0) + 1;
        }
      }
    }
    for (const [id, usage] of rounds) {
      const context = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
      for (const sum of [seen.all, phase]) {
        sum.rounds += 1;
        sum.context += context;
      }
      seen.harness.rounds += spared.get(id) ?? 0;
      seen.harness.context += (spared.get(id) ?? 0) * context;
    }
  }
  return seen;
}

const k = (n) => `${Math.round(n / 1000)}k`;
const million = (n) => `${(n / 1e6).toFixed(1)}M`;
export function spendLines({ all, phases, kinds, guides, typed, compactions, harness }, { jobs, release = false, finished = true, byHand: whole }) {
  const list = (counts) => Object.entries(counts).toSorted(([, a], [, b]) => b - a).map(([name, n]) => `${name} ${n}`).join(', ');
  const again = Object.fromEntries(Object.entries(guides).filter(([, n]) => n > 1));
  // The target is for the skills: what the practice's own shortcut spared counts as used.
  const own = { rounds: all.rounds + harness.rounds, context: all.context + harness.context };
  const over = ['rounds', 'context'].filter((key) => own[key] > FIRST[key] * TARGET);
  return [
    `Cost · ${all.rounds} rounds with the model, ${k(all.context / (all.rounds || 1))} tokens of context each, ${million(all.context)} in all, ${compactions} compactions`,
    ...Object.entries(phases).map(([name, p]) => `Cost · ${name}: ${p.rounds} rounds, ${p.calls} calls, ${million(p.context)} tokens of context`),
    ...(jobs ? [`Cost · for each of ${jobs} jobs, applying alone: ${((phases.apply?.rounds ?? 0) / jobs).toFixed(1)} rounds, ${k((phases.apply?.context ?? 0) / jobs)} tokens of context`] : []),
    `Cost · ${all.calls} calls: ${list(kinds)}`,
    `Cost · typed for scripts ${k(typed.scripts)} characters, for Sheet writes ${k(typed.writes)}. Of these ${k(typed.pointing)} only point at earlier results, which is the practice's own`,
    ...(whole ? [`Cost · a client that cannot pass results along would write ${k(whole.scripts)} characters for scripts and ${k(whole.writes)} for Sheet writes`] : []),
    ...(harness.calls ? [`Cost · harness savings, not the skills': ${harness.calls} calls stood for ${harness.stoodFor}, which spared about ${harness.rounds} rounds and ${million(harness.context)} tokens of context. Without that, about ${own.rounds} rounds and ${million(own.context)}`] : []),
    ...(Object.keys(again).length ? [`Cost · read more than once: ${list(again)}`] : []),
    ...(release ? [`Cost · target, half of the first release run: at most ${FIRST.rounds * TARGET} rounds and ${million(FIRST.context * TARGET)} tokens of context${harness.calls ? ', harness savings counted as used' : ''}. ${over.length ? `OVER in ${over.join(' and ')}` : finished ? 'Kept' : 'Says nothing, because the run did not get to the end'}`] : []),
  ];
}
