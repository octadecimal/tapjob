// Version 1 landing parity against fixed results recorded from commit 795a58d.
// Compares lost, partial, unclear, and complete saves followed by one hand edit or
// one deleted row, through both the plain and Claude Code connectors, for verify,
// heartbeat, unlock, and plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { endWrite, fillWrite, keepSave, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { ids, jobRecord, NOW, records, sheetValues } from '../skills/shared/fixtures/records.mjs';
import { TABS } from '../skills/shared/lib/schema.mjs';

const ME = 'person@example.test';
const SEARCH_SETTING = {
  key: 'search',
  value: JSON.stringify({ titles: ['Support Engineer'], locations: ['Remote (US)'], payFloor: null, skipEmployers: [], skipKinds: [] }),
  scope: '',
  source: 'tapjob',
  updatedAt: NOW,
};
const NONE = { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' };
const HAND_EDIT_HISTORY = JSON.stringify([{ source: 'hand edit', date: '2026-12-24', outcome: 'rejected', confidence: 'confirmed' }]);

// Fixed expected results recorded by running the exact matrix below against commit 795a58d.
const EXPECTED_795A58D = {
  'plain:lost:handEdit:verify': {
    ok: false,
    reason: 'Some writes have not landed.',
    writes: {
      appends: [{ tab: 'Jobs', count: 1 }],
      updates: [
        'Jobs.00000000-0000-4000-8000-000000000100.history',
        'Profile.historyCoverage.value',
        'Profile.historyCoverage.updatedAt',
        'Profile.lock.value',
        'Profile.lock.updatedAt',
      ],
    },
  },
  'plain:lost:handEdit:heartbeat': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:lost:handEdit:unlock': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:lost:handEdit:plan': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.historyCoverage.value', 'Profile.historyCoverage.updatedAt', 'Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:lost:deletedRow:verify': { ok: false, reason: 'A row in the Sheet does not match what was being written. Stop and check the Sheet.', writes: null },
  'plain:lost:deletedRow:heartbeat': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:lost:deletedRow:unlock': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:lost:deletedRow:plan': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.historyCoverage.value', 'Profile.historyCoverage.updatedAt', 'Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:partial:handEdit:verify': {
    ok: false,
    reason: 'Some writes have not landed.',
    writes: {
      appends: [{ tab: 'Jobs', count: 1 }],
      updates: [
        'Jobs.00000000-0000-4000-8000-000000000100.history',
        'Profile.historyCoverage.value',
        'Profile.historyCoverage.updatedAt',
        'Profile.lock.value',
        'Profile.lock.updatedAt',
      ],
    },
  },
  'plain:partial:handEdit:heartbeat': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:partial:handEdit:unlock': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:partial:handEdit:plan': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.historyCoverage.value', 'Profile.historyCoverage.updatedAt', 'Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:partial:deletedRow:verify': {
    ok: false,
    reason: 'Some writes have not landed.',
    writes: {
      appends: [{ tab: 'Jobs', count: 1 }],
      updates: [
        'Jobs.00000000-0000-4000-8000-000000000100.history',
        'Profile.historyCoverage.value',
        'Profile.historyCoverage.updatedAt',
        'Profile.lock.value',
        'Profile.lock.updatedAt',
      ],
    },
  },
  'plain:partial:deletedRow:heartbeat': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:partial:deletedRow:unlock': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:partial:deletedRow:plan': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.historyCoverage.value', 'Profile.historyCoverage.updatedAt', 'Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:unclear:handEdit:verify': {
    ok: false,
    reason: 'Some writes have not landed.',
    writes: { appends: [{ tab: 'Jobs', count: 1 }], updates: ['Jobs.00000000-0000-4000-8000-000000000100.history'] },
  },
  'plain:unclear:handEdit:heartbeat': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:unclear:handEdit:unlock': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:unclear:handEdit:plan': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.historyCoverage.value', 'Profile.historyCoverage.updatedAt', 'Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:unclear:deletedRow:verify': {
    ok: false,
    reason: 'Some writes have not landed.',
    writes: { appends: [{ tab: 'Jobs', count: 1 }], updates: ['Jobs.00000000-0000-4000-8000-000000000100.history'] },
  },
  'plain:unclear:deletedRow:heartbeat': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:unclear:deletedRow:unlock': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:unclear:deletedRow:plan': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.historyCoverage.value', 'Profile.historyCoverage.updatedAt', 'Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:complete:handEdit:verify': {
    ok: false,
    reason: 'Some writes have not landed.',
    writes: { appends: [], updates: ['Jobs.00000000-0000-4000-8000-000000000100.history'] },
  },
  'plain:complete:handEdit:heartbeat': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:complete:handEdit:unlock': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:complete:handEdit:plan': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.historyCoverage.value', 'Profile.historyCoverage.updatedAt', 'Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:complete:deletedRow:verify': {
    ok: false,
    reason: 'Some writes have not landed.',
    writes: { appends: [{ tab: 'Jobs', count: 1 }], updates: [] },
  },
  'plain:complete:deletedRow:heartbeat': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:complete:deletedRow:unlock': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.lock.value', 'Profile.lock.updatedAt'] } },
  'plain:complete:deletedRow:plan': { ok: true, reason: null, writes: { appends: [], updates: ['Profile.historyCoverage.value', 'Profile.historyCoverage.updatedAt', 'Profile.lock.value', 'Profile.lock.updatedAt'] } },

  'claude:lost:handEdit:verify': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:lost:handEdit:heartbeat': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:lost:handEdit:unlock': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:lost:handEdit:plan': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once. The rest is kept: run `plan` again with `"corrected": []` and only what is missing.',
    save: null,
    note: null,
  },
  'claude:lost:deletedRow:verify': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:lost:deletedRow:heartbeat': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:lost:deletedRow:unlock': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:lost:deletedRow:plan': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once. The rest is kept: run `plan` again with `"corrected": []` and only what is missing.',
    save: null,
    note: null,
  },
  'claude:partial:handEdit:verify': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:partial:handEdit:heartbeat': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:partial:handEdit:unlock': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:partial:handEdit:plan': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once. The rest is kept: run `plan` again with `"corrected": []` and only what is missing.',
    save: null,
    note: null,
  },
  'claude:partial:deletedRow:verify': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet. First send it again, with `"requests": [{"updateCells": {"fields": "tapjob:save:again"}}]`. Then go on in that run, with `"runId": "00000000-0000-4000-8000-000000008001"`. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:partial:deletedRow:heartbeat': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet. First send it again, with `"requests": [{"updateCells": {"fields": "tapjob:save:again"}}]`. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:partial:deletedRow:unlock': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet. First send it again, with `"requests": [{"updateCells": {"fields": "tapjob:save:again"}}]`. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:partial:deletedRow:plan': {
    ok: false,
    reason: 'Nothing was done: what `plan` wanted saved is not in the Sheet. First send it again, with `"requests": [{"updateCells": {"fields": "tapjob:save:again"}}]`. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once. The rest is kept: run `plan` again with `"corrected": []` and only what is missing.',
    save: null,
    note: null,
  },
  'claude:unclear:handEdit:verify': {
    ok: false,
    reason: 'Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:unclear:handEdit:heartbeat': {
    ok: false,
    reason: 'Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:unclear:handEdit:unlock': {
    ok: false,
    reason: 'Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:unclear:handEdit:plan': {
    ok: false,
    reason: 'Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once. The rest is kept: run `plan` again with `"corrected": []` and only what is missing.',
    save: null,
    note: null,
  },
  'claude:unclear:deletedRow:verify': {
    ok: false,
    reason: 'Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:unclear:deletedRow:heartbeat': {
    ok: false,
    reason: 'Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:unclear:deletedRow:unlock': {
    ok: false,
    reason: 'Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once.',
    save: null,
    note: null,
  },
  'claude:unclear:deletedRow:plan': {
    ok: false,
    reason: 'Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `"read": "latest"`, once. The rest is kept: run `plan` again with `"corrected": []` and only what is missing.',
    save: null,
    note: null,
  },
  'claude:complete:handEdit:verify': { ok: true, reason: null, save: null, note: null },
  'claude:complete:handEdit:heartbeat': { ok: true, reason: null, save: '2 changes to save', note: null },
  'claude:complete:handEdit:unlock': { ok: true, reason: null, save: '2 changes to save', note: null },
  'claude:complete:handEdit:plan': { ok: true, reason: null, save: '4 changes to save', note: null },
  'claude:complete:deletedRow:verify': { ok: true, reason: null, save: null, note: null },
  'claude:complete:deletedRow:heartbeat': { ok: true, reason: null, save: '2 changes to save', note: null },
  'claude:complete:deletedRow:unlock': { ok: true, reason: null, save: '2 changes to save', note: null },
  'claude:complete:deletedRow:plan': { ok: true, reason: null, save: '4 changes to save', note: null },
};

function baseRecords() {
  const all = records();
  all.Profile = [
    ...all.Profile.filter((r) => r.key !== 'search'),
    { ...SEARCH_SETTING },
  ];
  all.Jobs = [
    jobRecord('A', { selected: false, listId: null, number: null, history: [] }),
  ];
  all.Applications = [];
  all.Replies = [];
  return all;
}

function initialPlanInput(runId, { claude = false } = {}) {
  return {
    runId,
    width: 'everything',
    sources: ['careers'],
    candidates: [{
      employer: 'NewCo', title: 'Support Engineer', location: 'Remote (US)', postingId: 'NC-1',
      url: 'https://careers.newco.example.test/jobs/1', aliases: [], source: 'careers', sourceKind: 'careers', pass: 1,
      destination: { trusted: true, open: true }, checkedAt: NOW, titleMatch: 'yes', locationMatch: 'yes',
      eligibility: [], requirements: NONE, mustHaves: [],
      pay: { min: 120000, max: 150000, currency: 'USD', period: 'year', basis: 'base' },
      fit: 'strong', reason: 'Matches duties',
    }],
    history: {
      entries: [{
        employer: 'Employer A', role: 'Example Role', postingId: 'P-A', url: 'https://jobs.example.test/A',
        evidence: 'mail-a', date: '2026-12-10', disposition: 'applied', confidence: 'confirmed',
      }],
      mail: { checked: true, complete: true },
    },
    ...(claude && { mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true } }),
  };
}

function summarizeWrites(writes) {
  if (!writes) return null;
  return {
    appends: (writes.appends ?? []).map((a) => ({ tab: a.tab, count: (a.records ?? a.rows ?? []).length })),
    updates: (writes.updates ?? []).map((u) => `${u.tab}.${u.id}.${u.header}`),
  };
}

async function runPlainScenario(saveMode, mutation, command) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-v1p-'));
  try {
    const root = join(base, 'project');
    const lockRoot = join(base, 'locks');
    mkdirSync(join(root, '.tapjob'), { recursive: true });
    const resumeFile = join(root, 'resume.pdf');
    writeFileSync(resumeFile, 'synthetic resume bytes');
    const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice' };
    writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));

    const services = createPracticeServices(baseRecords());
    let clock = Date.parse(NOW);
    let seq = 8000;
    const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
    const read = async () => ({
      root, binding, accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata(),
      tabs: (await readSnapshot(services)).tabs, now: new Date(clock += 1000).toISOString(),
    });
    const applyAll = async (writes) => {
      for (const a of writes.appends ?? []) await services.sheet.appendRecords(a.tab, a.records);
      for (const u of writes.updates ?? []) await services.sheet.updateCells([u]);
    };

    const locked = find('lock', await read(), { lockRoot, newId });
    await applyAll(locked.writes);
    const planned = find('plan', { ...(await read()), ...initialPlanInput(locked.runId) }, { lockRoot, newId });

    const jobUpdates = planned.writes.updates.filter((u) => u.tab === 'Jobs');
    const lockUpdates = planned.writes.updates.filter((u) => u.tab === 'Profile');
    if (saveMode === 'complete') {
      await applyAll(planned.writes);
    } else if (saveMode === 'partial') {
      if (mutation === 'handEdit') {
        for (const u of jobUpdates) await services.sheet.updateCells([u]);
      } else {
        for (const a of planned.writes.appends) await services.sheet.appendRecords(a.tab, a.records);
      }
    } else if (saveMode === 'unclear') {
      if (mutation === 'handEdit') {
        for (const u of [...jobUpdates, ...lockUpdates]) await services.sheet.updateCells([u]);
      } else {
        for (const a of planned.writes.appends) await services.sheet.appendRecords(a.tab, a.records);
        for (const u of lockUpdates) await services.sheet.updateCells([u]);
      }
    }

    const snapBefore = await readSnapshot(services);
    const histCol = snapBefore.tabs.Jobs.pages[0].values[0].indexOf('history');
    if (mutation === 'handEdit') {
      await services.sheet.updateCells([{ tab: 'Jobs', row: 2, column: histCol, value: HAND_EDIT_HISTORY }]);
    }
    const readMutated = async () => {
      const r = await read();
      if (mutation === 'deletedRow') {
        const vals = r.tabs.Jobs.pages[0].values;
        if (vals.length > 2) vals.splice(2, 1);
        else if (vals.length > 1) vals.splice(1, 1);
      }
      return r;
    };

    let res;
    if (command === 'verify') {
      res = find('verify', { ...(await readMutated()), writes: planned.writes }, { lockRoot, newId });
    } else if (command === 'heartbeat') {
      res = find('heartbeat', { ...(await readMutated()), runId: locked.runId }, { lockRoot, newId });
    } else if (command === 'unlock') {
      res = find('unlock', { ...(await readMutated()), runId: locked.runId, stop: 'done' }, { lockRoot, newId });
    } else if (command === 'plan') {
      res = find('plan', {
        ...(await readMutated()),
        runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
        history: { entries: [], mail: { checked: true, complete: true } },
      }, { lockRoot, newId });
    }
    return { ok: Boolean(res.ok), reason: res.reason ?? null, writes: summarizeWrites(res.writes) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

async function runClaudeScenario(saveMode, mutation, command) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-v1c-'));
  try {
    const proj = join(base, 'project');
    const locks = join(base, 'locks');
    mkdirSync(join(proj, '.tapjob'), { recursive: true });
    writeFileSync(join(proj, 'resume.pdf'), 'synthetic resume bytes');

    const all = baseRecords();
    const connector = createClaudeConnector({ address: ME });
    const tabList = Object.keys(TABS);
    const tabs = tabList.map((title, i) => ({ sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? []) }));
    const sheet = connector.add(ME, 'Tapjob - V1 Parity', { tabs });
    const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: sheet.id, deviceId: ids.device, writerEpoch: 1, active: true, mailbox: ME, resumeFile: join(proj, 'resume.pdf'), installedRevision: 'practice' };
    writeFileSync(join(proj, '.tapjob', 'binding.json'), JSON.stringify(binding));

    let clock = Date.now() - 30_000;
    let callNum = 0;
    let seq = 8000;
    const session = 'claude-v1-parity';
    const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
    const nextNow = () => new Date(clock += 2000).toISOString();

    const runStep = (cmd, extra = {}) => {
      const id = `r-${callNum += 1}`;
      const pre = { hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id } };
      fillRead(pre, { project: proj, now: nextNow() });
      const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
      const raw = connector.call('get_spreadsheet', req);
      const post = { hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: req, tool_response: raw, transcript_path: join(base, 't.jsonl'), cwd: proj };
      keepRead(post, { project: proj, now: nextNow(), lockRoot: locks });
      let taken;
      const res = find(cmd, {
        root: proj, read: 'latest',
        file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' },
        accounts: [ME], now: nextNow(), ...extra,
      }, { session, project: proj, lockRoot: locks, newId, onRead: (r) => { taken = r; } });
      if (taken && res.writes) {
        const { writes, ...rest } = res;
        return keepSave(rest, { ...writes, writes }, { session, project: proj, taken, step: cmd, now: nextNow(), lockRoot: locks });
      }
      return res;
    };

    const sendWrite = ({ mode = 'complete', mutationKind = 'handEdit' } = {}) => {
      const id = `w-${callNum += 1}`;
      const ev = { hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: [SAVE_REQUEST] } };
      const filled = fillWrite(ev, { project: proj, now: nextNow(), lockRoot: locks });
      const reqs = filled.hookSpecificOutput.updatedInput.requests;
      if (mode === 'complete') {
        const resp = connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: reqs });
        endWrite({ hook_event_name: 'PostToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, tool_response: resp }, { project: proj });
      } else if (mode === 'lost') {
        endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '400 INVALID_ARGUMENT' }, { project: proj });
      } else if (mode === 'partial') {
        const sub = mutationKind === 'handEdit'
          ? reqs.filter((r) => r.updateCells && r.updateCells.start.sheetId === sheet.tabs.find((t) => t.title === 'Jobs').sheetId)
          : reqs.filter((r) => r.appendCells);
        if (sub.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: sub });
        endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '400 INVALID_ARGUMENT' }, { project: proj });
      } else if (mode === 'unclear') {
        if (mutationKind === 'deletedRow') {
          const sub = reqs.filter((r) => r.appendCells);
          if (sub.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: sub });
        }
        endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '503 UNAVAILABLE' }, { project: proj });
      }
    };

    const locked = runStep('lock');
    sendWrite({ mode: 'complete' });
    runStep('plan', initialPlanInput(locked.runId, { claude: true }));
    sendWrite({ mode: saveMode, mutationKind: mutation });

    const jobsTab = sheet.tabs.find((t) => t.title === 'Jobs').rows;
    const histCol = jobsTab[0].indexOf('history');
    if (mutation === 'handEdit') {
      jobsTab[1][histCol] = HAND_EDIT_HISTORY;
    } else if (mutation === 'deletedRow') {
      if (jobsTab.length > 2) jobsTab.splice(2, 1);
      else if (jobsTab.length > 1) jobsTab.splice(1, 1);
    }

    let res;
    if (command === 'verify') {
      res = runStep('verify', { writes: 'latest' });
    } else if (command === 'heartbeat') {
      res = runStep('heartbeat', { runId: locked.runId });
    } else if (command === 'unlock') {
      res = runStep('unlock', { runId: locked.runId, stop: 'done' });
    } else if (command === 'plan') {
      res = runStep('plan', {
        runId: locked.runId, width: 'everything', sources: ['careers'], candidates: [],
        mailbox: { query: `deliveredto:${ME} newer_than:30d`, found: true },
        history: { entries: [], mail: { checked: true, complete: true } },
      });
    }
    return { ok: Boolean(res.ok), reason: res.reason ?? null, save: res.save ?? null, note: res.note ?? null };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

for (const connector of ['plain', 'claude']) {
  for (const saveMode of ['lost', 'partial', 'unclear', 'complete']) {
    for (const mutation of ['handEdit', 'deletedRow']) {
      test(`v1 landing parity vs 795a58d: ${connector} ${saveMode} save + ${mutation} (verify, heartbeat, unlock, plan)`, async () => {
        for (const command of ['verify', 'heartbeat', 'unlock', 'plan']) {
          const key = `${connector}:${saveMode}:${mutation}:${command}`;
          const actual = connector === 'plain'
            ? await runPlainScenario(saveMode, mutation, command)
            : await runClaudeScenario(saveMode, mutation, command);
          assert.deepEqual(actual, EXPECTED_795A58D[key], key);
        }
      });
    }
  }
}
