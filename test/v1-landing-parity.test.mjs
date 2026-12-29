// Version 1 landing parity against fixed results recorded from commit b1a5420.
// Compares lost, partial, unclear, and complete saves followed by one hand edit or
// one deleted row, through both the plain and Claude Code connectors, for verify,
// heartbeat, unlock, and plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { endWrite, fillWrite, keepSave, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { applicationRecord, ids, jobRecord, NOW, records, sheetValues } from '../skills/shared/fixtures/records.mjs';
import { TABS } from '../skills/shared/lib/schema.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { applyOnce, createWorld, reconcileRun, startRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import * as prepareCli from '../skills/tapjob-apply/prepare/cli.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { buildHistoryMark, formatHistoryRows } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';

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

// Fixed expected results recorded by running the exact matrix below against commit b1a5420.
const EXPECTED_B1A5420 = {
  "plain:lost:handEdit:verify": {
    "ok": false,
    "reason": "Some writes have not landed.",
    "writes": {
      "appends": [
        {
          "tab": "Jobs",
          "count": 1
        }
      ],
      "updates": [
        "Jobs.00000000-0000-4000-8000-000000000100.history",
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:lost:handEdit:heartbeat": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:lost:handEdit:unlock": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:lost:handEdit:plan": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:lost:deletedRow:verify": {
    "ok": false,
    "reason": "A row in the Sheet does not match what was being written. Stop and check the Sheet.",
    "writes": null
  },
  "plain:lost:deletedRow:heartbeat": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:lost:deletedRow:unlock": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:lost:deletedRow:plan": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:partial:handEdit:verify": {
    "ok": false,
    "reason": "Some writes have not landed.",
    "writes": {
      "appends": [
        {
          "tab": "Jobs",
          "count": 1
        }
      ],
      "updates": [
        "Jobs.00000000-0000-4000-8000-000000000100.history",
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:partial:handEdit:heartbeat": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:partial:handEdit:unlock": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:partial:handEdit:plan": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:partial:deletedRow:verify": {
    "ok": false,
    "reason": "Some writes have not landed.",
    "writes": {
      "appends": [
        {
          "tab": "Jobs",
          "count": 1
        }
      ],
      "updates": [
        "Jobs.00000000-0000-4000-8000-000000000100.history",
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:partial:deletedRow:heartbeat": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:partial:deletedRow:unlock": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:partial:deletedRow:plan": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:unclear:handEdit:verify": {
    "ok": false,
    "reason": "Some writes have not landed.",
    "writes": {
      "appends": [
        {
          "tab": "Jobs",
          "count": 1
        }
      ],
      "updates": [
        "Jobs.00000000-0000-4000-8000-000000000100.history"
      ]
    }
  },
  "plain:unclear:handEdit:heartbeat": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:unclear:handEdit:unlock": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:unclear:handEdit:plan": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:unclear:deletedRow:verify": {
    "ok": false,
    "reason": "Some writes have not landed.",
    "writes": {
      "appends": [
        {
          "tab": "Jobs",
          "count": 1
        }
      ],
      "updates": [
        "Jobs.00000000-0000-4000-8000-000000000100.history"
      ]
    }
  },
  "plain:unclear:deletedRow:heartbeat": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:unclear:deletedRow:unlock": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:unclear:deletedRow:plan": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:complete:handEdit:verify": {
    "ok": false,
    "reason": "Some writes have not landed.",
    "writes": {
      "appends": [],
      "updates": [
        "Jobs.00000000-0000-4000-8000-000000000100.history"
      ]
    }
  },
  "plain:complete:handEdit:heartbeat": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:complete:handEdit:unlock": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:complete:handEdit:plan": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:complete:deletedRow:verify": {
    "ok": false,
    "reason": "Some writes have not landed.",
    "writes": {
      "appends": [
        {
          "tab": "Jobs",
          "count": 1
        }
      ],
      "updates": []
    }
  },
  "plain:complete:deletedRow:heartbeat": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:complete:deletedRow:unlock": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "plain:complete:deletedRow:plan": {
    "ok": true,
    "reason": null,
    "writes": {
      "appends": [],
      "updates": [
        "Profile.historyCoverage.value",
        "Profile.historyCoverage.updatedAt",
        "Profile.lock.value",
        "Profile.lock.updatedAt"
      ]
    }
  },
  "claude:lost:handEdit:verify": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:lost:handEdit:heartbeat": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:lost:handEdit:unlock": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:lost:handEdit:plan": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once. The rest is kept: run `plan` again with `\"corrected\": []` and only what is missing.",
    "save": null,
    "note": null
  },
  "claude:lost:deletedRow:verify": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:lost:deletedRow:heartbeat": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:lost:deletedRow:unlock": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:lost:deletedRow:plan": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once. The rest is kept: run `plan` again with `\"corrected\": []` and only what is missing.",
    "save": null,
    "note": null
  },
  "claude:partial:handEdit:verify": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:partial:handEdit:heartbeat": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:partial:handEdit:unlock": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:partial:handEdit:plan": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run `plan` again first, and it goes by what the Sheet says now. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once. The rest is kept: run `plan` again with `\"corrected\": []` and only what is missing.",
    "save": null,
    "note": null
  },
  "claude:partial:deletedRow:verify": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet. First send it again, with `\"requests\": [{\"updateCells\": {\"fields\": \"tapjob:save:again\"}}]`. Then go on in that run, with `\"runId\": \"00000000-0000-4000-8000-000000008001\"`. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:partial:deletedRow:heartbeat": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet. First send it again, with `\"requests\": [{\"updateCells\": {\"fields\": \"tapjob:save:again\"}}]`. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:partial:deletedRow:unlock": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet. First send it again, with `\"requests\": [{\"updateCells\": {\"fields\": \"tapjob:save:again\"}}]`. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:partial:deletedRow:plan": {
    "ok": false,
    "reason": "Nothing was done: what `plan` wanted saved is not in the Sheet. First send it again, with `\"requests\": [{\"updateCells\": {\"fields\": \"tapjob:save:again\"}}]`. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once. The rest is kept: run `plan` again with `\"corrected\": []` and only what is missing.",
    "save": null,
    "note": null
  },
  "claude:unclear:handEdit:verify": {
    "ok": false,
    "reason": "Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:unclear:handEdit:heartbeat": {
    "ok": false,
    "reason": "Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:unclear:handEdit:unlock": {
    "ok": false,
    "reason": "Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:unclear:handEdit:plan": {
    "ok": false,
    "reason": "Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once. The rest is kept: run `plan` again with `\"corrected\": []` and only what is missing.",
    "save": null,
    "note": null
  },
  "claude:unclear:deletedRow:verify": {
    "ok": false,
    "reason": "Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:unclear:deletedRow:heartbeat": {
    "ok": false,
    "reason": "Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:unclear:deletedRow:unlock": {
    "ok": false,
    "reason": "Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once.",
    "save": null,
    "note": null
  },
  "claude:unclear:deletedRow:plan": {
    "ok": false,
    "reason": "Nothing was done: a write of the Sheet may still be on its way. Wait 3 minutes. Read the Sheet again: mcp__claude_ai_Google_Sheets__get_spreadsheet with the `spreadsheetId` alone, then send `\"read\": \"latest\"`, once. The rest is kept: run `plan` again with `\"corrected\": []` and only what is missing.",
    "save": null,
    "note": null
  },
  "claude:complete:handEdit:verify": {
    "ok": true,
    "reason": null,
    "save": null,
    "note": null
  },
  "claude:complete:handEdit:heartbeat": {
    "ok": true,
    "reason": null,
    "save": "2 changes to save",
    "note": null
  },
  "claude:complete:handEdit:unlock": {
    "ok": true,
    "reason": null,
    "save": "2 changes to save",
    "note": null
  },
  "claude:complete:handEdit:plan": {
    "ok": true,
    "reason": null,
    "save": "4 changes to save",
    "note": null
  },
  "claude:complete:deletedRow:verify": {
    "ok": true,
    "reason": null,
    "save": null,
    "note": null
  },
  "claude:complete:deletedRow:heartbeat": {
    "ok": true,
    "reason": null,
    "save": "2 changes to save",
    "note": null
  },
  "claude:complete:deletedRow:unlock": {
    "ok": true,
    "reason": null,
    "save": "2 changes to save",
    "note": null
  },
  "claude:complete:deletedRow:plan": {
    "ok": true,
    "reason": null,
    "save": "4 changes to save",
    "note": null
  }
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
      test(`v1 landing parity vs b1a5420: ${connector} ${saveMode} save + ${mutation} (verify, heartbeat, unlock, plan)`, async () => {
        for (const command of ['verify', 'heartbeat', 'unlock', 'plan']) {
          const key = `${connector}:${saveMode}:${mutation}:${command}`;
          const actual = connector === 'plain'
            ? await runPlainScenario(saveMode, mutation, command)
            : await runClaudeScenario(saveMode, mutation, command);
          assert.deepEqual(actual, EXPECTED_B1A5420[key], key);
        }
      });
    }
  }
}

// ---- Full ordered saved-cells-with-values parity against commit b1a5420 ----
// Covers every version 1 step that writes: run start/stop, batch history, batch park,
// prepare, attempt (begin/record/dispatch/finish/close), retry, tracking, and search.

const manifestFixture = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const normVal = (header, value) => (header === 'attemptId' && typeof value === 'string' && UUID_RE.test(value) ? '<uuid>' : value);
const normAppends = (appends = []) => appends.map((a) => ({ tab: a.tab, rows: a.rows ?? (a.values ? [a.values] : []) }));
const normCells = (cells = []) => cells.map(({ tab, row, column, header, value }) => ({ tab, row, column, header, value: normVal(header, value) }));
const normStep = (res) => ({
  ok: res.ok ?? res.status,
  before: normCells(res.before ?? res.writes?.before ?? []),
  appends: normAppends(res.appends ?? res.writes?.appends ?? (res.append?.length ? [{ tab: res.append[0].tab, rows: res.rows }] : [])),
  updates: normCells(res.updates ?? res.update ?? res.writes?.updates ?? []),
});

const EXPECTED_WRITES_B1A5420 = {
  "run.start": {
    "ok": true,
    "before": [],
    "appends": [
      {
        "tab": "Profile",
        "rows": [
          [
            "lock",
            "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:01.000Z\"}",
            "",
            "tapjob",
            "2026-12-23T22:30:01.000Z"
          ]
        ]
      }
    ],
    "updates": []
  },
  "run.stop": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": ""
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      }
    ]
  },
  "batch.history": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Jobs",
        "row": 8,
        "column": 18,
        "header": "history",
        "value": "[{\"source\":\"mail\",\"date\":\"2026-12-01\",\"outcome\":\"notApplied\",\"confidence\":\"confirmed\",\"was\":\"uncertain\"}]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 8,
        "header": "blockers",
        "value": "[]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 10,
        "header": "nextAction",
        "value": ""
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 7,
        "header": "state",
        "value": "queued"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:02.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      }
    ]
  },
  "batch.park.history": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Applications",
        "row": 2,
        "column": 8,
        "header": "blockers",
        "value": "[\"history\"]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 9,
        "header": "answerIds",
        "value": "[]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 10,
        "header": "nextAction",
        "value": "Site says already applied"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 7,
        "header": "state",
        "value": "parked"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:02.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      }
    ]
  },
  "batch.park.capability": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Applications",
        "row": 3,
        "column": 8,
        "header": "blockers",
        "value": "[\"capability\"]"
      },
      {
        "tab": "Applications",
        "row": 3,
        "column": 9,
        "header": "answerIds",
        "value": "[]"
      },
      {
        "tab": "Applications",
        "row": 3,
        "column": 10,
        "header": "nextAction",
        "value": "By hand"
      },
      {
        "tab": "Applications",
        "row": 3,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:03.000Z"
      },
      {
        "tab": "Applications",
        "row": 3,
        "column": 7,
        "header": "state",
        "value": "parked"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:03.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:03.000Z"
      }
    ]
  },
  "prepare": {
    "ok": "prepared",
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Applications",
        "row": 8,
        "column": 7,
        "header": "state",
        "value": "prepared"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 5,
        "header": "channel",
        "value": "web"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 6,
        "header": "destination",
        "value": "https://jobs.example.test/H?utm_source=x"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 8,
        "header": "blockers",
        "value": "[]"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 9,
        "header": "answerIds",
        "value": "[\"aaa19b10-dd52-8c80-ab76-0ebb81c50acd\"]"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 10,
        "header": "nextAction",
        "value": ""
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 11,
        "header": "referencesUsed",
        "value": "[]"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 14,
        "header": "letterPath",
        "value": ""
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 17,
        "header": "evidence",
        "value": "[{\"at\":\"2026-12-22T17:00:00Z\",\"kind\":\"approved\",\"detail\":\"synthetic batch approval\",\"title\":\"Example Role\",\"url\":\"https://jobs.example.test/H\"},{\"at\":\"2026-12-23T22:30:04.000Z\",\"kind\":\"prepared\",\"detail\":\"web application prepared, nothing sent\"}]"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:04.000Z"
      }
    ]
  },
  "attempt.begin": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:05.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:05.000Z"
      }
    ]
  },
  "attempt.record": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:06.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:06.000Z"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 4,
        "header": "attemptId",
        "value": "<uuid>"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 3,
        "header": "runId",
        "value": "00000000-0000-4000-8000-000000000004"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 12,
        "header": "proofDevice",
        "value": "00000000-0000-4000-8000-000000000002"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 13,
        "header": "proofPath",
        "value": "proof/00000000-0000-4000-8000-000000000207/"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 15,
        "header": "attemptedAt",
        "value": "2026-12-23T22:30:06.000Z"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 16,
        "header": "mailDay",
        "value": ""
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 10,
        "header": "nextAction",
        "value": ""
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:06.000Z"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 7,
        "header": "state",
        "value": "submitting"
      }
    ]
  },
  "attempt.dispatch": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": []
  },
  "attempt.finish": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Applications",
        "row": 8,
        "column": 17,
        "header": "evidence",
        "value": "[{\"at\":\"2026-12-22T17:00:00Z\",\"kind\":\"approved\",\"detail\":\"synthetic batch approval\",\"title\":\"Example Role\",\"url\":\"https://jobs.example.test/H\"},{\"at\":\"2026-12-23T22:30:04.000Z\",\"kind\":\"prepared\",\"detail\":\"web application prepared, nothing sent\"},{\"at\":\"2026-12-23T22:30:08.000Z\",\"kind\":\"nativeSuccess\",\"detail\":\"jobs.example.test acknowledged this application\"}]"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 10,
        "header": "nextAction",
        "value": ""
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:08.000Z"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 7,
        "header": "state",
        "value": "submitted"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:08.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:08.000Z"
      }
    ]
  },
  "attempt.close": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": []
  },
  "retry.planRetry": {
    "ok": true,
    "before": [],
    "appends": [
      {
        "tab": "Applications",
        "rows": [
          [
            "9ba80444-36c8-8b47-855f-ced405a8907e",
            "00000000-0000-4000-8000-000000000107",
            "00000000-0000-4000-8000-000000000006",
            "",
            "",
            "web",
            "https://jobs.example.test/H",
            "queued",
            "[]",
            "[\"00000000-0000-4000-8000-000000000021\"]",
            "",
            "[]",
            "",
            "",
            "",
            "",
            "",
            "[{\"at\":\"2026-12-25T23:30:10.000Z\",\"kind\":\"retryOf\",\"applicationId\":\"00000000-0000-4000-8000-000000000207\",\"detail\":\"Follows an attempt recorded as failed\"}]",
            "",
            "2026-12-25T23:30:10.000Z"
          ]
        ]
      }
    ],
    "updates": [
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000005\",\"epoch\":1,\"start\":\"2026-12-25T23:30:07.000Z\",\"heartbeat\":\"2026-12-25T23:30:10.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-25T23:30:10.000Z"
      }
    ]
  },
  "track.reconcile": {
    "ok": true,
    "before": [],
    "appends": [
      {
        "tab": "Replies",
        "rows": [
          [
            "8e9e1390-5bce-834d-881e-abace9c8c82d",
            "00000000-0000-4000-8000-000000000207",
            "mail-1",
            "receipt",
            "2026-12-23T22:42:06.000Z",
            "matched",
            "[]"
          ]
        ]
      }
    ],
    "updates": [
      {
        "tab": "Applications",
        "row": 8,
        "column": 10,
        "header": "nextAction",
        "value": ""
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 17,
        "header": "evidence",
        "value": "[{\"at\":\"2026-12-22T17:00:00Z\",\"kind\":\"approved\",\"detail\":\"synthetic batch approval\",\"title\":\"Example Role\",\"url\":\"https://jobs.example.test/H\"},{\"at\":\"2026-12-23T22:30:05.000Z\",\"kind\":\"interrupted\",\"detail\":\"connection lost\"},{\"at\":\"2026-12-23T22:42:07.000Z\",\"kind\":\"receipt\",\"detail\":\"Receipt from mail.example.test\",\"messageId\":\"mail-1\",\"receivedAt\":\"2026-12-23T22:42:06.000Z\"}]"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:42:07.000Z"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 7,
        "header": "state",
        "value": "confirmed"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:42:07.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:42:07.000Z"
      }
    ]
  },
  "track.reconciled": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": []
  },
  "search.lock": {
    "ok": true,
    "before": [],
    "appends": [
      {
        "tab": "Profile",
        "rows": [
          [
            "lock",
            "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000008101\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:01.000Z\"}",
            "",
            "tapjob-find",
            "2026-12-23T22:30:01.000Z"
          ]
        ]
      }
    ],
    "updates": []
  },
  "search.plan": {
    "ok": true,
    "before": [],
    "appends": [
      {
        "tab": "Jobs",
        "rows": [
          [
            "00000000-0000-4000-8000-000000008102",
            "NewCo",
            "newco",
            "Support Engineer",
            "Remote (US)",
            "NC-1",
            "https://careers.newco.example.test/jobs/1",
            "[]",
            "careers",
            "2026-12-23T22:30:00Z",
            "unverified",
            120000,
            150000,
            "USD",
            "year",
            "base",
            "strong",
            "Waiting on eligibility (-): Licensed? · Matches duties",
            "[]",
            "00000000-0000-4000-8000-000000008103",
            1,
            false,
            false
          ]
        ]
      }
    ],
    "updates": [
      {
        "tab": "Jobs",
        "row": 2,
        "column": 18,
        "header": "history",
        "value": "[{\"source\":\"mail-a\",\"date\":\"2026-12-10\",\"outcome\":\"applied\",\"confidence\":\"confirmed\"}]"
      },
      {
        "tab": "Profile",
        "row": 19,
        "column": 1,
        "header": "value",
        "value": "{\"confirmed\":true,\"confirmedNoPriorHistory\":false,\"sources\":[\"synthetic table\"],\"from\":\"2026-01-01\",\"to\":\"2026-12-22\",\"gaps\":[],\"undated\":[]}"
      },
      {
        "tab": "Profile",
        "row": 19,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000008101\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:02.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      }
    ]
  },
  "search.trim": {
    "ok": true,
    "before": [],
    "appends": [
      {
        "tab": "Answers",
        "rows": [
          [
            "e7a3d85b-e0bf-8141-8a6e-8433a6483972",
            "Licensed?",
            "[]",
            "{\"field\":\"eligibility/licensed?\",\"jurisdiction\":\"\",\"recipient\":[\"newco\"],\"reuse\":\"reusable\"}",
            "yes",
            "person",
            false,
            "2026-12-23T22:30:03.000Z"
          ]
        ]
      }
    ],
    "updates": [
      {
        "tab": "Jobs",
        "row": 3,
        "column": 10,
        "header": "verification",
        "value": "verified"
      },
      {
        "tab": "Jobs",
        "row": 3,
        "column": 21,
        "header": "selected",
        "value": true
      },
      {
        "tab": "Jobs",
        "row": 3,
        "column": 17,
        "header": "reason",
        "value": "Matches duties"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000008101\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:03.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:03.000Z"
      }
    ]
  },
  "search.heartbeat": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000008101\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:04.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:04.000Z"
      }
    ]
  },
  "search.unlock": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": ""
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:05.000Z"
      }
    ]
  },
  "batch.offer": {
    "ok": true,
    "before": [],
    "appends": [
      {
        "tab": "Profile",
        "rows": [
          [
            "offer/00000000-0000-4000-8000-000000000007",
            "{\"at\":\"2026-12-23T22:30:02.000Z\",\"jobs\":[[\"00000000-0000-4000-8000-000000000100\",\"ca31ab255ebd213d\"],[\"00000000-0000-4000-8000-000000000101\",\"9ad3dcc5c77975db\"],[\"00000000-0000-4000-8000-000000000102\",\"9c4ba1c3ef10a73c\"]]}",
            "",
            "tapjob",
            "2026-12-23T22:30:02.000Z"
          ]
        ]
      }
    ],
    "updates": [
      {
        "tab": "Profile",
        "row": 21,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:02.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      }
    ]
  },
  "batch.approve": {
    "ok": true,
    "before": [],
    "appends": [
      {
        "tab": "Profile",
        "rows": [
          [
            "batch/b4d22d59-f19d-8198-816d-267aeff58ac1",
            "{\"listId\":\"00000000-0000-4000-8000-000000000007\",\"mode\":\"away\",\"approvedAt\":\"2026-12-23T22:30:03.000Z\",\"scope\":{\"jobs\":[[\"00000000-0000-4000-8000-000000000100\",\"ca31ab255ebd213d\"],[\"00000000-0000-4000-8000-000000000101\",\"9ad3dcc5c77975db\"],[\"00000000-0000-4000-8000-000000000102\",\"9c4ba1c3ef10a73c\"]]},\"count\":3,\"ready\":false}",
            "",
            "tapjob",
            "2026-12-23T22:30:03.000Z"
          ]
        ]
      },
      {
        "tab": "Applications",
        "rows": [
          [
            "28cd05d4-88d5-8bc1-83f9-78a14d2319a6",
            "00000000-0000-4000-8000-000000000100",
            "b4d22d59-f19d-8198-816d-267aeff58ac1",
            "",
            "",
            "",
            "",
            "queued",
            "[]",
            "[]",
            "",
            "[]",
            "",
            "",
            "",
            "",
            "",
            "[{\"at\":\"2026-12-23T22:30:03.000Z\",\"kind\":\"approved\",\"detail\":\"Approved with “apply to all”\",\"title\":\"Example Role\",\"url\":\"https://a.example.test/job\"}]",
            "",
            "2026-12-23T22:30:03.000Z"
          ]
        ]
      },
      {
        "tab": "Applications",
        "rows": [
          [
            "3370b766-0e3d-821f-8d0a-e26cdbd28abe",
            "00000000-0000-4000-8000-000000000101",
            "b4d22d59-f19d-8198-816d-267aeff58ac1",
            "",
            "",
            "",
            "",
            "queued",
            "[]",
            "[]",
            "",
            "[]",
            "",
            "",
            "",
            "",
            "",
            "[{\"at\":\"2026-12-23T22:30:03.000Z\",\"kind\":\"approved\",\"detail\":\"Approved with “apply to all”\",\"title\":\"Example Role\",\"url\":\"https://b.example.test/job\"}]",
            "",
            "2026-12-23T22:30:03.000Z"
          ]
        ]
      },
      {
        "tab": "Applications",
        "rows": [
          [
            "8f2237f5-54cc-894e-8f8e-8ca9f9a5fc62",
            "00000000-0000-4000-8000-000000000102",
            "b4d22d59-f19d-8198-816d-267aeff58ac1",
            "",
            "",
            "",
            "",
            "queued",
            "[]",
            "[]",
            "",
            "[]",
            "",
            "",
            "",
            "",
            "",
            "[{\"at\":\"2026-12-23T22:30:03.000Z\",\"kind\":\"approved\",\"detail\":\"Approved with “apply to all”\",\"title\":\"Example Role\",\"url\":\"https://c.example.test/job\"}]",
            "",
            "2026-12-23T22:30:03.000Z"
          ]
        ]
      }
    ],
    "updates": [
      {
        "tab": "Profile",
        "row": 21,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:03.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:03.000Z"
      }
    ]
  },
  "batch.ready": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Profile",
        "row": 23,
        "column": 1,
        "header": "value",
        "value": "{\"listId\":\"00000000-0000-4000-8000-000000000007\",\"mode\":\"away\",\"approvedAt\":\"2026-12-23T22:30:03.000Z\",\"scope\":{\"jobs\":[[\"00000000-0000-4000-8000-000000000100\",\"ca31ab255ebd213d\"],[\"00000000-0000-4000-8000-000000000101\",\"9ad3dcc5c77975db\"],[\"00000000-0000-4000-8000-000000000102\",\"9c4ba1c3ef10a73c\"]]},\"count\":3,\"ready\":true}"
      },
      {
        "tab": "Profile",
        "row": 23,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:04.000Z"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:04.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:04.000Z"
      }
    ]
  },
  "batch.next": {
    "ok": true,
    "before": [],
    "appends": [
      {
        "tab": "Profile",
        "rows": [
          [
            "run/00000000-0000-4000-8000-000000000004",
            "{\"startedAt\":\"2026-12-23T22:30:01.000Z\",\"blockedSites\":[],\"visited\":{},\"marks\":{},\"lastSite\":\"a.example.test\",\"lastAt\":\"2026-12-23T22:30:05.000Z\"}",
            "",
            "tapjob",
            "2026-12-23T22:30:05.000Z"
          ]
        ]
      }
    ],
    "updates": [
      {
        "tab": "Profile",
        "row": 21,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:05.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:05.000Z"
      }
    ]
  },
  "batch.block": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Profile",
        "row": 24,
        "column": 1,
        "header": "value",
        "value": "{\"startedAt\":\"2026-12-23T22:30:01.000Z\",\"blockedSites\":[\"b.example.test\"],\"visited\":{},\"marks\":{},\"lastSite\":\"a.example.test\",\"lastAt\":\"2026-12-23T22:30:05.000Z\",\"blockedAt\":{\"b.example.test\":\"2026-12-23T22:30:06.000Z\"}}"
      },
      {
        "tab": "Profile",
        "row": 24,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:06.000Z"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:06.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:06.000Z"
      }
    ]
  },
  "batch.cancel": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Profile",
        "row": 23,
        "column": 1,
        "header": "value",
        "value": "{\"listId\":\"00000000-0000-4000-8000-000000000007\",\"mode\":\"away\",\"approvedAt\":\"2026-12-23T22:30:03.000Z\",\"scope\":{\"jobs\":[[\"00000000-0000-4000-8000-000000000100\",\"ca31ab255ebd213d\"],[\"00000000-0000-4000-8000-000000000101\",\"9ad3dcc5c77975db\"],[\"00000000-0000-4000-8000-000000000102\",\"9c4ba1c3ef10a73c\"]]},\"count\":3,\"ready\":true,\"cancelledAt\":\"2026-12-23T22:30:07.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 23,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:07.000Z"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:07.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:07.000Z"
      }
    ]
  },
  "batch.answer": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Answers",
        "row": 2,
        "column": 5,
        "header": "source",
        "value": "person"
      },
      {
        "tab": "Answers",
        "row": 2,
        "column": 6,
        "header": "ownWording",
        "value": false
      },
      {
        "tab": "Answers",
        "row": 2,
        "column": 7,
        "header": "answeredAt",
        "value": "2026-12-23T22:30:06.000Z"
      },
      {
        "tab": "Answers",
        "row": 2,
        "column": 4,
        "header": "value",
        "value": "2 weeks"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:06.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:06.000Z"
      }
    ]
  },
  "batch.verify": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": []
  },
  "attempt.abort": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Applications",
        "row": 8,
        "column": 16,
        "header": "mailDay",
        "value": ""
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 10,
        "header": "nextAction",
        "value": "Prepare again: changed my mind"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:04.000Z"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 17,
        "header": "evidence",
        "value": "[{\"at\":\"2026-12-22T17:00:00Z\",\"kind\":\"approved\",\"detail\":\"synthetic batch approval\",\"title\":\"Example Role\",\"url\":\"https://jobs.example.test/H\"},{\"at\":\"2026-12-23T22:30:04.000Z\",\"kind\":\"preDispatchAbort\",\"detail\":\"changed my mind\"}]"
      },
      {
        "tab": "Applications",
        "row": 8,
        "column": 7,
        "header": "state",
        "value": "aborted"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:04.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:04.000Z"
      }
    ]
  },
  "batch.history.emptyNote": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Jobs",
        "row": 8,
        "column": 18,
        "header": "history",
        "value": "[{\"source\":\"mail\",\"date\":\"2026-12-01\",\"outcome\":\"notApplied\",\"confidence\":\"confirmed\",\"was\":\"uncertain\"}]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 8,
        "header": "blockers",
        "value": "[]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 10,
        "header": "nextAction",
        "value": ""
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 7,
        "header": "state",
        "value": "queued"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:02.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      }
    ]
  },
  "batch.history.alreadyRuledOut": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Jobs",
        "row": 8,
        "column": 18,
        "header": "history",
        "value": "[{\"source\":\"mail\",\"date\":\"2026-12-01\",\"outcome\":\"notApplied\",\"confidence\":\"confirmed\",\"was\":\"uncertain\"}]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 8,
        "header": "blockers",
        "value": "[\"historyRule\"]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 10,
        "header": "nextAction",
        "value": "Prior history or another application rules this one out."
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:02.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      }
    ]
  },
  "batch.history.alreadyUnconfirmed": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Jobs",
        "row": 8,
        "column": 18,
        "header": "history",
        "value": "[{\"source\":\"mail\",\"date\":\"2026-12-01\",\"outcome\":\"notApplied\",\"confidence\":\"confirmed\",\"was\":\"uncertain\"}]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 8,
        "header": "blockers",
        "value": "[\"historyCoverage\"]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 10,
        "header": "nextAction",
        "value": "Confirm your earlier applications first"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:02.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 21,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      }
    ]
  },
  "batch.history.nonParkedLift": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Jobs",
        "row": 8,
        "column": 18,
        "header": "history",
        "value": "[{\"source\":\"mail\",\"date\":\"2026-12-01\",\"outcome\":\"notApplied\",\"confidence\":\"confirmed\",\"was\":\"uncertain\"}]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 8,
        "header": "blockers",
        "value": "[]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:02.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      }
    ]
  },
  "batch.history.unpickedEmptyNote": {
    "ok": true,
    "before": [],
    "appends": [],
    "updates": [
      {
        "tab": "Jobs",
        "row": 8,
        "column": 18,
        "header": "history",
        "value": "[{\"source\":\"mail\",\"date\":\"2026-12-01\",\"outcome\":\"notApplied\",\"confidence\":\"confirmed\",\"was\":\"uncertain\"}]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 8,
        "header": "blockers",
        "value": "[]"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 19,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 10,
        "header": "nextAction",
        "value": ""
      },
      {
        "tab": "Applications",
        "row": 2,
        "column": 7,
        "header": "state",
        "value": "queued"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 1,
        "header": "value",
        "value": "{\"device\":\"00000000-0000-4000-8000-000000000002\",\"run\":\"00000000-0000-4000-8000-000000000004\",\"epoch\":1,\"start\":\"2026-12-23T22:30:01.000Z\",\"heartbeat\":\"2026-12-23T22:30:02.000Z\"}"
      },
      {
        "tab": "Profile",
        "row": 22,
        "column": 4,
        "header": "updatedAt",
        "value": "2026-12-23T22:30:02.000Z"
      }
    ]
  }
};

test('v1 write-order and value parity vs b1a5420 across every writing step (run, batch, prepare, attempt/abort, retry, tracking, search)', async () => {
  const actual = {};

  // run.start and run.stop
  {
    const world = createWorld({ steps: batch });
    try {
      const started = await world.step('start', { runId: ids.run });
      actual['run.start'] = normStep(started);
      await world.save(started);
      world.runId = started.runId;
      actual['run.stop'] = normStep(await world.step('stop', {}));
    } finally {
      world.cleanup();
    }
  }

  // batch.history
  {
    const world = createWorld({
      steps: batch,
      change(all) {
        const j = all.Jobs.find((x) => x.jobId === ids.job.H);
        j.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }];
        all.Applications = [applicationRecord('H', 'parked', {
          applicationId: ids.app.H, jobId: ids.job.H,
          blockers: ['history'], nextAction: 'Confirm earlier application',
          updatedAt: '2026-12-22T10:00:00.000Z',
          evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: j.title, url: j.url }],
        })];
      },
    });
    try {
      await startRun(world, ids.run);
      actual['batch.history'] = normStep(await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied' }] }));
    } finally {
      world.cleanup();
    }
  }

  // batch.park (history + capability)
  {
    const world = createWorld({
      steps: batch,
      change(all) {
        all.Applications = [
          applicationRecord('H', 'queued', { applicationId: ids.app.H, jobId: ids.job.H, blockers: [], nextAction: '' }),
          applicationRecord('A', 'queued', { applicationId: ids.app.A, jobId: ids.job.A, blockers: [], nextAction: '' }),
        ];
      },
    });
    try {
      await startRun(world, ids.run);
      const pHist = await world.step('park', { applicationIds: [ids.app.H], blocker: 'history', nextAction: 'Site says already applied' });
      actual['batch.park.history'] = normStep(pHist);
      await world.save(pHist);
      actual['batch.park.capability'] = normStep(await world.step('park', { applicationIds: [ids.app.A], blocker: 'capability', nextAction: 'By hand' }));
    } finally {
      world.cleanup();
    }
  }

  // prepare + attempt (begin, record, dispatch, finish, close)
  {
    const world = createWorld({
      steps: batch,
      change(all) {
        Object.assign(all.Applications.find((a) => a.applicationId === ids.app.H), { state: 'queued', channel: '', destination: '', answerIds: [] });
      },
    });
    try {
      await startRun(world, ids.run);
      const field = (key, label, type, more) => ({ key, label, type, required: true, visible: true, submitsForm: false, about: 'applicant', ...more });
      const fields = [
        field('name', 'Full name', 'text', { meaning: 'fullName', value: '' }),
        field('consent', 'I certify that this is accurate', 'checkbox', { meaning: 'standardConsent', checked: false }),
        field('cv', 'Résumé', 'file', { meaning: 'resume', accept: '.pdf', files: [] }),
      ];
      const form = { url: 'https://jobs.example.test/H?utm_source=x', fields, captcha: false, guardTripped: 0, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false };
      const facts = [{ meaning: 'fullName', value: 'Sam Example', source: 'resume' }];
      let prep;
      for (let round = 1; round <= 4 && prep?.status !== 'prepared'; round += 1) {
        const snap = await readSnapshot(world.services);
        world.time += 1000;
        prep = await prepareCli.step({
          project: world.root, applicationId: ids.app.H, runId: world.runId, now: world.now(),
          accounts: await world.services.mail.accounts(), file: await world.services.sheet.fileMetadata(), tabs: snap.tabs,
          jurisdiction: 'US', posting: { url: 'https://jobs.example.test/H', title: 'Example Role' }, facts,
          channel: 'web', form, round,
        }, { lockRoot: world.lockRoot });
        await world.save({ appends: prep.rows.map((values) => ({ tab: 'Answers', values })), updates: prep.update });
        for (const { op, key, value, path } of prep.actions) {
          const f = fields.find((x) => x.key === key);
          if (op === 'set') f.value = value;
          else if (op === 'clear') f.value = '';
          else if (op === 'check' || op === 'uncheck') f.checked = op === 'check';
          else if (op === 'upload') Object.assign(f, { files: [{ name: 'resume.pdf', digest: sha256(readFileSync(resolve(world.root, path))) }], beside: ['resume.pdf'], upload: { state: 'taken', says: 'resume.pdf' } });
        }
      }
      actual.prepare = normStep(prep);
      const manifest = JSON.parse(readFileSync(join(world.root, 'proof', ids.app.H, 'manifest.json'), 'utf8'));
      const common = { manifest, transport: { name: 'browser', singleAction: true, automaticRetries: false } };
      world.prepares = false;
      for (const [key, stepName, extra] of [
        ['attempt.begin', 'begin', common],
        ['attempt.record', 'record', common],
        ['attempt.dispatch', 'dispatch', { ...common, action: 'submit', page: form }],
        ['attempt.finish', 'finish', { applicationId: ids.app.H, outcome: { kind: 'nativeSuccess', acknowledgement: 'We received your application.' } }],
        ['attempt.close', 'close', { applicationId: ids.app.H }],
      ]) {
        const res = await world.step(stepName, extra);
        actual[key] = normStep(res);
        await world.save(res);
      }
    } finally {
      world.cleanup();
    }
  }

  // retry.planRetry
  {
    const world = createWorld({ steps: { ...batch, ...track } });
    try {
      await startRun(world, ids.run);
      await applyOnce(world, manifestFixture, { site: (w) => { w.submits += 1; return { kind: 'unknown', detail: 'connection lost' }; } });
      world.later(49);
      await startRun(world, ids.otherRun, { takeover: { runId: world.runId, personConfirmedStopped: true } });
      await reconcileRun(world, {
        search: { complete: true, from: '2026-12-20T00:00:00Z', through: world.now() },
        messages: [],
        findings: [{ applicationId: manifestFixture.applicationId, finding: 'notSubmitted', statement: 'I looked in the portal and it is not there.' }],
      });
      actual['retry.planRetry'] = normStep(await world.step('planRetry', { applicationId: manifestFixture.applicationId, manifest: manifestFixture }));
    } finally {
      world.cleanup();
    }
  }

  // track.reconcile and track.reconciled
  {
    const world = createWorld({ steps: { ...batch, ...track } });
    try {
      await startRun(world, ids.run);
      await applyOnce(world, manifestFixture, { site: (w) => { w.submits += 1; return { kind: 'unknown', detail: 'connection lost' }; } });
      world.later(0.2);
      const rec = await world.step('reconcile', {
        search: { complete: true, from: '2026-12-20T00:00:00Z', through: world.now() },
        messages: [{
          messageId: 'mail-1', account: 'person@example.test',
          from: 'Employer H <no-reply@mail.example.test>',
          subject: 'We received your application',
          text: 'Thank you for applying to Employer H for the Example Role position.',
          receivedAt: world.now(), kind: 'receipt',
        }],
      });
      actual['track.reconcile'] = normStep(rec);
      await world.save(rec);
      actual['track.reconciled'] = normStep(await world.step('reconciled', { checked: rec.checked }));
    } finally {
      world.cleanup();
    }
  }

  // search (lock, plan, trim, heartbeat, unlock)
  {
    const base = mkdtempSync(join(tmpdir(), 'tapjob-v1w-'));
    try {
      const root = join(base, 'project');
      const lockRoot = join(base, 'locks');
      mkdirSync(join(root, '.tapjob'), { recursive: true });
      const resumeFile = join(root, 'resume.pdf');
      writeFileSync(resumeFile, 'synthetic resume bytes');
      const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice' };
      writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));
      const all = baseRecords();
      all.Answers = [];
      const services = createPracticeServices(all);
      let clock = Date.parse(NOW);
      let seq = 8100;
      const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
      const read = async () => ({
        root, binding, accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata(),
        tabs: (await readSnapshot(services)).tabs, now: new Date(clock += 1000).toISOString(),
      });
      const apply = async (w) => {
        for (const a of w.appends ?? []) await services.sheet.appendRecords(a.tab, a.records);
        for (const u of w.updates ?? []) await services.sheet.updateCells([u]);
      };
      const locked = find('lock', await read(), { lockRoot, newId });
      actual['search.lock'] = normStep(locked);
      await apply(locked.writes);

      const planned = find('plan', {
        ...(await read()),
        runId: locked.runId, width: 'everything', sources: ['careers'],
        candidates: [{
          employer: 'NewCo', title: 'Support Engineer', location: 'Remote (US)', postingId: 'NC-1',
          url: 'https://careers.newco.example.test/jobs/1', aliases: [], source: 'careers', sourceKind: 'careers', pass: 1,
          destination: { trusted: true, open: true }, checkedAt: NOW, titleMatch: 'yes', locationMatch: 'yes',
          eligibility: [{ question: 'Licensed?', status: 'unknown' }], requirements: NONE, mustHaves: [],
          pay: { min: 120000, max: 150000, currency: 'USD', period: 'year', basis: 'base' },
          fit: 'strong', reason: 'Matches duties',
        }],
        history: {
          entries: [{ employer: 'Employer A', role: 'Example Role', postingId: 'P-A', url: 'https://jobs.example.test/A', evidence: 'mail-a', date: '2026-12-10', disposition: 'applied', confidence: 'confirmed' }],
          mail: { checked: true, complete: true },
        },
      }, { lockRoot, newId });
      actual['search.plan'] = normStep(planned);
      await apply(planned.writes);

      const trimmed = find('trim', {
        ...(await read()),
        runId: locked.runId, listId: planned.summary.listId, eligibility: { 1: 'yes' },
      }, { lockRoot, newId });
      actual['search.trim'] = normStep(trimmed);
      await apply(trimmed.writes);

      const beat = find('heartbeat', { ...(await read()), runId: locked.runId }, { lockRoot, newId });
      actual['search.heartbeat'] = normStep(beat);
      await apply(beat.writes);

      actual['search.unlock'] = normStep(find('unlock', { ...(await read()), runId: locked.runId, stop: 'done' }, { lockRoot, newId }));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }

  // batch.approve, batch.ready, batch.next, batch.block, batch.cancel (Point 8)
  const openList = (more) => (r) => {
    r.Applications = [];
    r.Answers = [];
    r.Profile = r.Profile.filter((p) => !p.key.startsWith('batch/'));
    const site = (l) => ({ url: `https://${l.toLowerCase()}.example.test/job` });
    r.Jobs = ['A', 'B', 'C'].map((l) => jobRecord(l, site(l))).concat(jobRecord('D', { ...site('D'), selected: false, dismissed: true }));
    more?.(r);
  };
  {
    const world = createWorld({ steps: batch, change: openList() });
    try {
      await startRun(world, ids.run);
      const off = await world.step('offer', { listId: ids.list });
      actual['batch.offer'] = normStep(off);
      await world.save(off);
      const app = await world.step('approve', { listId: ids.list, mode: 'away' });
      actual['batch.approve'] = normStep(app);
      await world.save(app);
      const rdy = await world.step('ready', { batchId: app.batchId });
      actual['batch.ready'] = normStep(rdy);
      await world.save(rdy);
      const nxt = await world.step('next', { mode: 'away' });
      actual['batch.next'] = normStep(nxt);
      await world.save(nxt);
      const blk = await world.step('block', { site: 'b.example.test' });
      actual['batch.block'] = normStep(blk);
      await world.save(blk);
      actual['batch.cancel'] = normStep(await world.step('cancel', { batchId: app.batchId }));
    } finally {
      world.cleanup();
    }
  }

  // batch.answer (Point 8)
  {
    const world = createWorld({
      steps: batch,
      change: openList((r) => {
        r.Answers = [{
          answerId: ids.answerStart, question: 'When can you start?', choices: ['Immediately', '2 weeks'],
          value: '', scope: { field: 'startDate', jurisdiction: 'US', recipient: 'any', reuse: 'reusable' },
          source: 'person', ownWording: false, answeredAt: NOW,
        }];
      }),
    });
    try {
      await startRun(world, ids.run);
      const off = await world.step('offer', { listId: ids.list });
      await world.save(off);
      const app = await world.step('approve', { listId: ids.list, mode: 'away' });
      await world.save(app);
      const rdy = await world.step('ready', { batchId: app.batchId });
      await world.save(rdy);
      const appRow = (await world.store()).applications.find((a) => a.jobId === ids.job.A);
      const prk = await world.step('park', { applicationIds: [appRow.applicationId], blocker: 'question', nextAction: 'Answer start date', answerIds: [ids.answerStart] });
      await world.save(prk);
      actual['batch.answer'] = normStep(await world.step('answer', { answerId: ids.answerStart, value: '2 weeks' }));
    } finally {
      world.cleanup();
    }
  }

  // batch.verify (Point 8)
  {
    const world = createWorld({ steps: batch });
    try {
      await startRun(world, ids.run);
      world.later(2 / 60);
      actual['batch.verify'] = normStep(await world.step('verify', {
        applicationId: ids.app.F, pageUrl: 'https://jobs.example.test/F', requestedAt: '2026-12-23T22:30:00Z',
        message: { account: 'person@example.test', from: 'noreply@jobs.example.test', receivedAt: '2026-12-23T22:31:00Z', links: ['https://jobs.example.test/verify?t=abc'] },
      }));
    } finally {
      world.cleanup();
    }
  }

  // attempt.abort (Point 8)
  {
    const world = createWorld({ steps: batch });
    try {
      await startRun(world, ids.run);
      const common = { manifest: manifestFixture, transport: { name: 'browser', singleAction: true, automaticRetries: false } };
      await world.save(await world.step('begin', common));
      await world.save(await world.step('record', common));
      actual['attempt.abort'] = normStep(await world.step('abort', { applicationId: manifestFixture.applicationId, reason: 'changed my mind' }));
    } finally {
      world.cleanup();
    }
  }

  // batch.history release cells already at target (Point 4)
  for (const [name, change] of [
    ['batch.history.emptyNote', (all) => {
      const j = all.Jobs.find((x) => x.jobId === ids.job.H);
      j.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }];
      all.Applications = [applicationRecord('H', 'parked', {
        applicationId: ids.app.H, jobId: ids.job.H,
        blockers: ['history'], nextAction: '',
        updatedAt: '2026-12-22T10:00:00.000Z',
        evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: j.title, url: j.url }],
      })];
    }],
    ['batch.history.alreadyRuledOut', (all) => {
      const jA = all.Jobs.find((x) => x.jobId === ids.job.A);
      const jH = all.Jobs.find((x) => x.jobId === ids.job.H);
      jA.employer = 'Employer H'; jA.employerKey = 'employer-h';
      jA.history = [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }];
      jH.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }];
      all.Applications = [applicationRecord('H', 'parked', {
        applicationId: ids.app.H, jobId: ids.job.H,
        blockers: ['history'], nextAction: 'Prior history or another application rules this one out.',
        updatedAt: '2026-12-22T10:00:00.000Z',
        evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: jH.title, url: jH.url }],
      })];
    }],
    ['batch.history.alreadyUnconfirmed', (all) => {
      all.Profile = all.Profile.filter((p) => p.key !== 'historyCoverage');
      const jH = all.Jobs.find((x) => x.jobId === ids.job.H);
      jH.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }];
      all.Applications = [applicationRecord('H', 'parked', {
        applicationId: ids.app.H, jobId: ids.job.H,
        blockers: ['history'], nextAction: 'Confirm your earlier applications first',
        updatedAt: '2026-12-22T10:00:00.000Z',
        evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: jH.title, url: jH.url }],
      })];
    }],
    ['batch.history.nonParkedLift', (all) => {
      const jH = all.Jobs.find((x) => x.jobId === ids.job.H);
      jH.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }];
      all.Applications = [applicationRecord('H', 'queued', {
        applicationId: ids.app.H, jobId: ids.job.H,
        blockers: ['history'], nextAction: '',
        updatedAt: '2026-12-22T10:00:00.000Z',
        evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: jH.title, url: jH.url }],
      })];
    }],
    ['batch.history.unpickedEmptyNote', (all) => {
      const jH = all.Jobs.find((x) => x.jobId === ids.job.H);
      jH.selected = false;
      jH.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }];
      all.Applications = [applicationRecord('H', 'parked', {
        applicationId: ids.app.H, jobId: ids.job.H,
        blockers: ['history'], nextAction: '',
        updatedAt: '2026-12-22T10:00:00.000Z',
        evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: jH.title, url: jH.url }],
      })];
    }],
  ]) {
    const world = createWorld({ steps: batch, change });
    try {
      await startRun(world, ids.run);
      actual[name] = normStep(await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied' }] }));
    } finally {
      world.cleanup();
    }
  }

  for (const [key, expected] of Object.entries(EXPECTED_WRITES_B1A5420)) {
    assert.deepEqual(actual[key], expected, `v1 write parity mismatch for ${key}`);
  }
});

test('batch.history releases in exact master order (blockers, updatedAt, nextAction, state) and is safe when cut after every part (v1 and v2)', async () => {
  // Version 1: exact order + cut after every single update cell
  const setupV1 = async () => {
    const world = createWorld({
      steps: batch,
      change(all) {
        const j = all.Jobs.find((x) => x.jobId === ids.job.H);
        j.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }];
        all.Applications = [applicationRecord('H', 'parked', {
          applicationId: ids.app.H, jobId: ids.job.H,
          blockers: ['history'], nextAction: 'Confirm earlier application',
          updatedAt: '2026-12-22T10:00:00.000Z',
          evidence: [{ at: '2026-12-22T10:00:00.000Z', kind: 'approved', detail: 'Approved', title: j.title, url: j.url }],
        })];
      },
    });
    await startRun(world, ids.run);
    return world;
  };

  let totalV1 = 0;
  {
    const probe = await setupV1();
    try {
      const res = await probe.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied' }] });
      assert.equal(res.ok, true, res.reason);
      const appHeaders = res.updates.filter((u) => u.tab === 'Applications').map((u) => u.header);
      assert.deepEqual(appHeaders, ['blockers', 'updatedAt', 'nextAction', 'state']);
      totalV1 = res.updates.length;
    } finally {
      probe.cleanup();
    }
  }

  for (let cut = 1; cut <= totalV1; cut += 1) {
    const world = await setupV1();
    try {
      const first = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied' }] });
      for (const u of first.updates.slice(0, cut)) await world.services.sheet.updateCells([u]);
      const mid = await world.store();
      const midApp = mid.applications.find((a) => a.applicationId === ids.app.H);
      // Because master order is blockers -> updatedAt -> nextAction -> state,
      // `state: 'queued'` never lands before `blockers` and `nextAction` are cleared.
      if (midApp.state === 'queued') {
        assert.deepEqual(midApp.blockers, [], `v1 cut ${cut}: queued row must have empty blockers`);
        assert.equal(midApp.nextAction, '', `v1 cut ${cut}: queued row must have cleared nextAction`);
      } else {
        // Before `state: 'queued'` lands, `away` never hands out a half-released row.
        const away = await world.step('next', { mode: 'away' });
        assert.equal(away.job, undefined, `v1 cut ${cut}: half-released parked row must not be handed out in away mode`);
      }
      // Completing the remaining updates (or repeating `batch.history` when `history` blocker still stands) finishes cleanly.
      if (midApp.blockers.includes('history')) {
        const repeat = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied' }] });
        assert.equal(repeat.ok, true, `v1 cut ${cut}: ${repeat.reason}`);
        await world.save(repeat);
      } else {
        for (const u of first.updates.slice(cut)) await world.services.sheet.updateCells([u]);
      }
      const done = await world.store();
      const doneApp = done.applications.find((a) => a.applicationId === ids.app.H);
      assert.equal(doneApp.state, 'queued', `v1 cut ${cut}`);
      assert.deepEqual(doneApp.blockers, [], `v1 cut ${cut}`);
      assert.equal(doneApp.nextAction, '', `v1 cut ${cut}`);
    } finally {
      world.cleanup();
    }
  }

  // Version 2: evidence FIRST, then exact master order (blockers, updatedAt, nextAction, state), cut after every part!
  const EMPTY_LIST = formatHistoryRows('', []);
  const setupV2 = async () => {
    const world = createWorld({
      version: 2,
      steps: batch,
      change(all) {
        all.Jobs = [all.Jobs.find((x) => x.jobId === ids.job.H)];
        all.Jobs[0].historyRows = EMPTY_LIST;
        all.Jobs[0].applicationStatus = APPLICATION_STATUS.NEEDS_REVIEW;
        all.Jobs[0].employerHistory = NO_EMPLOYER_HISTORY;
        all.Applications = [applicationRecord('H', 'parked', {
          applicationId: ids.app.H, jobId: ids.job.H,
          blockers: ['history'], nextAction: 'Site warning',
          updatedAt: '2026-12-22T10:00:00.000Z',
          evidence: [
            { at: '2026-12-22T09:00:00.000Z', kind: 'approved', detail: 'Approved', title: 'Example Role', url: 'https://jobs.example.test/H' },
            { at: '2026-12-22T10:00:00.000Z', kind: 'historyWarning', detail: 'Site warning' },
          ],
        })];
        all.ApplicationHistory = [];
        all.Replies = [];
      },
    });
    await startRun(world, ids.run);
    return world;
  };

  let totalV2 = 0;
  {
    const probe = await setupV2();
    try {
      const st = await probe.store();
      const mark = buildHistoryMark(st, st.jobs[0], { now: probe.now() });
      const res = await probe.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied', mark }] });
      assert.equal(res.ok, true, res.reason);
      const appHeaders = res.updates.filter((u) => u.tab === 'Applications').map((u) => u.header);
      assert.deepEqual(appHeaders, ['evidence', 'blockers', 'updatedAt', 'nextAction', 'state']);
      totalV2 = res.updates.length;
    } finally {
      probe.cleanup();
    }
  }

  for (let cut = 1; cut <= totalV2; cut += 1) {
    const world = await setupV2();
    try {
      const st = await world.store();
      const mark = buildHistoryMark(st, st.jobs[0], { now: world.now() });
      const first = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied', mark }] });
      for (const u of first.updates.slice(0, cut)) await world.services.sheet.updateCells([u]);
      const mid = await world.store();
      const midApp = mid.applications.find((a) => a.applicationId === ids.app.H);
      if (midApp.state === 'queued') {
        assert.ok(midApp.evidence.some((e) => e.kind === 'historyDenied' && e.mark === mark), `v2 cut ${cut}: denial must precede queued`);
        assert.deepEqual(midApp.blockers, [], `v2 cut ${cut}`);
        assert.equal(midApp.nextAction, '', `v2 cut ${cut}`);
      }
      const finish = await world.step('history', { resolutions: [{ jobId: ids.job.H, outcome: 'notApplied', mark }] });
      assert.equal(finish.ok, true, `v2 cut ${cut}: ${finish.reason}`);
      await world.save(finish);
      const done = await world.store();
      const doneApp = done.applications.find((a) => a.applicationId === ids.app.H);
      assert.equal(doneApp.state, 'queued', `v2 cut ${cut}`);
      assert.deepEqual(doneApp.blockers, [], `v2 cut ${cut}`);
      assert.equal(doneApp.nextAction, '', `v2 cut ${cut}`);
    } finally {
      world.cleanup();
    }
  }
});

// ---- Non-write / screen / #80 output parity against commit b1a5420 ----
// Compares check, searches, offer, report (find + batch), and status output.
const EXPECTED_OUTPUTS_B1A5420 = {
  "check.noHistory": {
    "ok": true,
    "criteria": {
      "titles": [
        "Support Engineer"
      ],
      "locations": [
        "Remote (US)"
      ],
      "payFloor": null,
      "skipEmployers": []
    },
    "openList": "00000000-0000-4000-8000-000000000007",
    "resume": [],
    "waiting": [],
    "lookUp": [],
    "historyQuestion": {
      "ask": "inventory"
    },
    "historyFrom": null,
    "historyKnown": null,
    "historyFirst": null,
    "historyUndated": [],
    "historyEmployers": [],
    "approval": {
      "ok": false,
      "why": "Earlier applications have not been checked yet.",
      "first": "Work through `historyQuestion` as step 3 of a search in SKILL.md says, before approving any job."
    }
  },
  "check.unconfirmedMailOnly": {
    "ok": true,
    "criteria": {
      "titles": [
        "Support Engineer"
      ],
      "locations": [
        "Remote (US)"
      ],
      "payFloor": null,
      "skipEmployers": []
    },
    "openList": "00000000-0000-4000-8000-000000000007",
    "resume": [],
    "waiting": [],
    "lookUp": [],
    "historyQuestion": {
      "ask": "inventory"
    },
    "historyFrom": null,
    "historyKnown": null,
    "historyFirst": null,
    "historyUndated": [],
    "historyEmployers": [
      {
        "employer": "Alpha Co",
        "url": "https://job-boards.greenhouse.io/alphaco/jobs/1"
      },
      {
        "employer": "Beta Co",
        "url": "https://jobs.lever.co/betaco/2"
      }
    ],
    "approval": {
      "ok": false,
      "why": "Earlier applications are not confirmed yet: Sent mail and receipts not fully checked.",
      "first": "Work through `historyQuestion` as step 3 of a search in SKILL.md says, before approving any job."
    }
  },
  "check.mailGapOnly": {
    "ok": true,
    "criteria": {
      "titles": [
        "Support Engineer"
      ],
      "locations": [
        "Remote (US)"
      ],
      "payFloor": null,
      "skipEmployers": []
    },
    "openList": "00000000-0000-4000-8000-000000000007",
    "resume": [],
    "waiting": [],
    "lookUp": [],
    "historyQuestion": {
      "ask": "gaps",
      "gaps": [
        "Sent mail and receipts not fully checked"
      ],
      "unsettled": []
    },
    "historyFrom": null,
    "historyKnown": null,
    "historyFirst": null,
    "historyUndated": [],
    "historyEmployers": [
      {
        "employer": "Alpha Co",
        "url": "https://job-boards.greenhouse.io/alphaco/jobs/1"
      },
      {
        "employer": "Beta Co",
        "url": "https://jobs.lever.co/betaco/2"
      }
    ],
    "approval": {
      "ok": false,
      "why": "Earlier applications are not confirmed yet: Sent mail and receipts not fully checked.",
      "first": "Finish the history check using the “Finish the history check” section in SKILL.md before naming any job; the person has nothing to answer."
    }
  },
  "check.otherGap": {
    "ok": true,
    "criteria": {
      "titles": [
        "Support Engineer"
      ],
      "locations": [
        "Remote (US)"
      ],
      "payFloor": null,
      "skipEmployers": []
    },
    "openList": "00000000-0000-4000-8000-000000000007",
    "resume": [],
    "waiting": [],
    "lookUp": [],
    "historyQuestion": {
      "ask": "gaps",
      "gaps": [
        "Not read: old log"
      ],
      "unsettled": []
    },
    "historyFrom": null,
    "historyKnown": null,
    "historyFirst": null,
    "historyUndated": [],
    "historyEmployers": [],
    "approval": {
      "ok": false,
      "why": "Earlier applications are not confirmed yet: Not read: old log.",
      "first": "Work through `historyQuestion` as step 3 of a search in SKILL.md says, before approving any job."
    }
  },
  "check.coveredOpenList": {
    "ok": true,
    "criteria": {
      "titles": [
        "Support Engineer"
      ],
      "locations": [
        "Remote (US)"
      ],
      "payFloor": null,
      "skipEmployers": []
    },
    "openList": "00000000-0000-4000-8000-000000000007",
    "resume": [],
    "waiting": [],
    "lookUp": [],
    "historyQuestion": null,
    "historyFrom": "2026-01-01",
    "historyKnown": "2026-01-01",
    "historyFirst": null,
    "historyUndated": [],
    "historyEmployers": [],
    "approval": {
      "ok": true,
      "jobs": [
        {
          "listId": "00000000-0000-4000-8000-000000000007",
          "number": 1,
          "employer": "Alpha Co",
          "title": "Example Role",
          "url": "https://job-boards.greenhouse.io/alphaco/jobs/1"
        },
        {
          "listId": "00000000-0000-4000-8000-000000000007",
          "number": 2,
          "employer": "Beta Co",
          "title": "Example Role",
          "url": "https://jobs.lever.co/betaco/2"
        }
      ]
    }
  },
  "check.coveredFollowingOnApprovedList": {
    "ok": true,
    "criteria": {
      "titles": [
        "Support Engineer"
      ],
      "locations": [
        "Remote (US)"
      ],
      "payFloor": null,
      "skipEmployers": []
    },
    "openList": null,
    "resume": [],
    "waiting": [],
    "lookUp": [],
    "historyQuestion": null,
    "historyFrom": "2026-01-01",
    "historyKnown": "2026-01-01",
    "historyFirst": null,
    "historyUndated": [],
    "historyEmployers": [],
    "approval": {
      "ok": true,
      "jobs": [
        {
          "listId": "00000000-0000-4000-8000-000000000007",
          "number": 2,
          "employer": "Beta Co",
          "title": "Example Role",
          "url": "https://jobs.lever.co/betaco/2"
        }
      ]
    }
  },
  "searches.multiSystem": {
    "ok": true,
    "alerts": "from:(linkedin.com OR indeed.com)",
    "history": [
      "(((\"Alpha\" OR \"Beta\" OR \"Gamma\" OR \"Delta\") (\"your application\" OR \"application for\" OR \"application to\" OR \"application with\" OR \"application at\" OR \"application was\" OR \"application has\" OR \"you applied\" OR \"for applying\" OR \"applying for\" OR \"applying to\" OR \"your interest in\" OR \"your candidacy\" OR \"your interview\" OR \"time to apply\" OR \"writing to apply\" OR \"received your resume\" OR \"received your CV\" OR \"other candidates\" OR subject:(application OR applying OR applied OR candidate OR candidacy OR interview))) OR ((from:greenhouse.io OR from:greenhouse-mail.io) (\"Alpha\")) OR ((from:lever.co) (\"Beta\")) OR ((from:ashbyhq.com) (\"Gamma\")) OR from:deltaco.example OR to:deltaco.example) -from:jobalerts-noreply@linkedin.com -from:jobs-listings@linkedin.com -from:alert@indeed.com after:1767139200"
    ],
    "unchecked": []
  },
  "searches.unknownDate": {
    "ok": true,
    "alerts": "from:(linkedin.com OR indeed.com)",
    "history": [
      "(((\"Alpha\" OR \"Beta\") (\"your application\" OR \"application for\" OR \"application to\" OR \"application with\" OR \"application at\" OR \"application was\" OR \"application has\" OR \"you applied\" OR \"for applying\" OR \"applying for\" OR \"applying to\" OR \"your interest in\" OR \"your candidacy\" OR \"your interview\" OR \"time to apply\" OR \"writing to apply\" OR \"received your resume\" OR \"received your CV\" OR \"other candidates\" OR subject:(application OR applying OR applied OR candidate OR candidacy OR interview))) OR ((from:greenhouse.io OR from:greenhouse-mail.io) (\"Alpha\")) OR ((from:lever.co) (\"Beta\"))) -from:jobalerts-noreply@linkedin.com -from:jobs-listings@linkedin.com -from:alert@indeed.com"
    ],
    "unchecked": []
  },
  "offer.ok": {
    "ok": true,
    "count": 3,
    "left": [],
    "screen": "**Tapjob · Apply · 14:30**\n\n- Jobs to apply to · 3\n- Saved time zone · America/Los\\_Angeles\n- Before Submit · Many sites get your details as they are filled in and your résumé as it is attached. Files go as late as the form allows. Some forms ask more only once they have the file, so a job may still wait for you after that.\n\n| # | Job | Posted location | Posted pay | Fit |\n| --- | --- | --- | --- | --- |\n| 1 | Employer A · Example Role | Remote | Unstated | strong · synthetic |\n| 2 | Employer B · Example Role | Remote | Unstated | strong · synthetic |\n| 3 | Employer C · Example Role | Remote | Unstated | strong · synthetic |\n\n---\n\n**What you can do next**\n\n- Answer “Away” or “Here” to apply to all of these.\n- Say “remove 4, 9” to drop jobs by number first.\n"
  },
  "offer.mailGapRefusal": {
    "ok": false,
    "reason": "Your earlier applications are not confirmed yet (Sent mail and receipts not fully checked). Finish the history check with `tapjob-find` first and do not ask the person to approve anything yet.",
    "gaps": [
      "Sent mail and receipts not fully checked"
    ],
    "finish": "historyCheck"
  },
  "offer.otherGapRefusal": {
    "ok": false,
    "reason": "Your earlier applications are not confirmed yet (Not read: old log). Confirm them with `tapjob-find` first, so nothing can be approved yet.",
    "gaps": [
      "Not read: old log"
    ]
  },
  "offer.nothingApprovable": {
    "ok": false,
    "reason": "Nothing on that list can be applied to.",
    "left": [
      {
        "jobId": "00000000-0000-4000-8000-000000000100",
        "number": 1,
        "employer": "Employer A",
        "why": "You may have applied to this before: Example Role, 2026-12-01.",
        "ask": [
          {
            "jobId": "00000000-0000-4000-8000-000000000100",
            "employer": "Employer A",
            "role": "Example Role",
            "date": "2026-12-01"
          }
        ]
      },
      {
        "jobId": "00000000-0000-4000-8000-000000000101",
        "number": 2,
        "employer": "Employer B",
        "why": "You may have applied to this before: Example Role, 2026-12-01.",
        "ask": [
          {
            "jobId": "00000000-0000-4000-8000-000000000101",
            "employer": "Employer B",
            "role": "Example Role",
            "date": "2026-12-01"
          }
        ]
      },
      {
        "jobId": "00000000-0000-4000-8000-000000000102",
        "number": 3,
        "employer": "Employer C",
        "why": "You may have applied to this before: Example Role, 2026-12-01.",
        "ask": [
          {
            "jobId": "00000000-0000-4000-8000-000000000102",
            "employer": "Employer C",
            "role": "Example Role",
            "date": "2026-12-01"
          }
        ]
      }
    ]
  },
  "find.report.covered": {
    "ok": true,
    "screen": "**Tapjob · Find · 14:30**\n\n- On the list · 2\n- Ticked · 2\n- [Open your private Sheet](https://docs.google.com/spreadsheets/d/sheet-synthetic-1/edit)\n\n| # | Job | Fit | Why |\n| --- | --- | --- | --- |\n| 1 | Alpha Co · Example Role | strong | synthetic |\n| 2 | Beta Co · Example Role | strong | synthetic |\n\n---\n\n**What you can do next**\n\n- Say “apply to all” to apply to the 2 ticked jobs.\n- Say “remove 4, 9” to drop jobs by number, or untick them in the Sheet.\n- Say “find more” to keep searching.\n"
  },
  "find.report.mailGapOnly": {
    "ok": true,
    "screen": "**Tapjob · Find · 14:30**\n\n- On the list · 2\n- Ticked · 2\n- Earlier applications not confirmed · new job counts are provisional\n- [Open your private Sheet](https://docs.google.com/spreadsheets/d/sheet-synthetic-1/edit)\n\n| # | Job | Fit | Why |\n| --- | --- | --- | --- |\n| 1 | Alpha Co · Example Role | strong | synthetic |\n| 2 | Beta Co · Example Role | strong | synthetic |\n\n---\n\n**What you can do next**\n\n- Say “finish my history check”, so these jobs can be approved.\n- Say “remove 4, 9” to drop jobs by number, or untick them in the Sheet.\n- Say “find more” to keep searching.\n"
  },
  "find.report.otherGap": {
    "ok": true,
    "screen": "**Tapjob · Find · 14:30**\n\n- On the list · 2\n- Ticked · 2\n- Earlier applications not confirmed · new job counts are provisional\n- [Open your private Sheet](https://docs.google.com/spreadsheets/d/sheet-synthetic-1/edit)\n\n| # | Job | Fit | Why |\n| --- | --- | --- | --- |\n| 1 | Alpha Co · Example Role | strong | synthetic |\n| 2 | Beta Co · Example Role | strong | synthetic |\n\n---\n\n**What you can do next**\n\n- Answer the questions about your earlier applications, so new jobs can be counted.\n- Say “remove 4, 9” to drop jobs by number, or untick them in the Sheet.\n- Say “find more” to keep searching.\n"
  },
  "batch.report": {
    "ok": true,
    "screen": "**Tapjob · Apply · Here · 14:30**\n\n- ✓✓ Confirmed · 1\n- ✉ Emailed · 1\n- ! Needs you · 2\n- ? Uncertain · 1\n- ◇ Prepared · 1\n- ○ Queued · 1\n- – Skipped · 1\n- Estimated time with you · about 3 minutes\n- A sent application without a receipt is not proof either way\n- Applications without a record of their answers on this machine · 4\n\n| What needs you | Jobs waiting |\n| --- | --- |\n| Question: When can you start? · Employer C | 1 |\n| Sign in · Employer D | 1 |\n\n---\n\n**What you can do next**\n\n- Say “finish the rest” to answer once and continue the jobs that need you.\n- Say “check my receipts” for the uncertain application. Nothing is sent again.\n- Say “show what needs me” to see each job that needs you.\n- Say “apply to all” to continue with the 2 jobs not yet sent.\n",
    "earlier": [],
    "questions": [
      {
        "answerId": "00000000-0000-4000-8000-000000000020",
        "question": "When can you start?",
        "choices": [],
        "employers": [
          "Employer C"
        ],
        "jobIds": [
          "00000000-0000-4000-8000-000000000102"
        ]
      }
    ]
  },
  "status.summary.covered": {
    "blocked": false,
    "text": "**Tapjob · Status · 14:30**\n\n- ○ Queued · 2\n\n---\n\n**What you can do next**\n\n- Say “apply to all” to continue with the 2 jobs not yet sent.\n- Say “what’s my status?” again at any time.\n"
  },
  "status.needs.covered": {
    "blocked": false,
    "text": "**Tapjob · Status · 14:30**\n\n- Nothing needs you right now\n\n---\n\n**What you can do next**\n\n- Say “apply to all” to continue with the 2 jobs not yet sent.\n- Say “what’s my status?” for the full counts.\n"
  },
  "status.summary.mailGapOnly": {
    "blocked": false,
    "text": "**Tapjob · Status · 14:30**\n\n- ○ Queued · 2\n- Earlier applications not confirmed · new job counts are provisional\n\n---\n\n**What you can do next**\n\n- Say “finish my history check”, so these jobs can be approved.\n- Say “what’s my status?” again at any time.\n"
  },
  "status.summary.otherGap": {
    "blocked": false,
    "text": "**Tapjob · Status · 14:30**\n\n- ○ Queued · 2\n- Earlier applications not confirmed · new job counts are provisional\n\n---\n\n**What you can do next**\n\n- Say “find jobs” to confirm your earlier applications.\n- Say “what’s my status?” again at any time.\n"
  }
};

test('v1 output parity vs b1a5420 across check, searches, offer, report, and status', async () => {
  const actual = {};
  const openList = (more) => (r) => {
    r.Applications = [];
    r.Answers = [];
    r.Profile = r.Profile.filter((p) => !p.key.startsWith('batch/'));
    const site = (l) => ({ url: `https://${l.toLowerCase()}.example.test/job` });
    r.Jobs = ['A', 'B', 'C'].map((l) => jobRecord(l, site(l))).concat(jobRecord('D', { ...site('D'), selected: false, dismissed: true }));
    more?.(r);
  };
  async function withFindEnv(change, fn) {
    const base = mkdtempSync(join(tmpdir(), 'tapjob-v1o-'));
    try {
      const root = join(base, 'project');
      const lockRoot = join(base, 'locks');
      mkdirSync(join(root, '.tapjob'), { recursive: true });
      const resumeFile = join(root, 'resume.pdf');
      writeFileSync(resumeFile, 'synthetic resume bytes');
      const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice' };
      writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));
      const all = records();
      all.Profile = [
        ...all.Profile.filter((r) => r.key !== 'search' && !r.key.startsWith('batch/')),
        { ...SEARCH_SETTING },
      ];
      all.Answers = [];
      all.Applications = [];
      all.Replies = [];
      all.Jobs = [
        jobRecord('A', { employer: 'Alpha Co', employerKey: 'alpha-co', url: 'https://job-boards.greenhouse.io/alphaco/jobs/1', listId: ids.list, number: 1, selected: true, history: [] }),
        jobRecord('B', { employer: 'Beta Co', employerKey: 'beta-co', url: 'https://jobs.lever.co/betaco/2', listId: ids.list, number: 2, selected: true, history: [] }),
      ];
      change?.(all);
      const services = createPracticeServices(all);
      const read = async () => ({
        root, binding, accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata(),
        tabs: (await readSnapshot(services)).tabs, now: NOW,
      });
      const opts = { lockRoot, project: root, canApply: true };
      return await fn({ root, lockRoot, binding, services, read, opts });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }

  actual['check.noHistory'] = await withFindEnv((all) => {
    all.Profile = all.Profile.filter((p) => p.key !== 'historyCoverage');
  }, async ({ read, opts }) => find('check', await read(), opts));

  actual['check.unconfirmedMailOnly'] = await withFindEnv((all) => {
    all.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify({
      confirmed: false, confirmedNoPriorHistory: false, sources: [], from: '', to: '',
      gaps: ['Sent mail and receipts not fully checked'], undated: [],
    });
  }, async ({ read, opts }) => find('check', await read(), opts));

  actual['check.mailGapOnly'] = await withFindEnv((all) => {
    all.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify({
      confirmed: true, confirmedNoPriorHistory: false, sources: [], from: '', to: '',
      gaps: ['Sent mail and receipts not fully checked'], undated: [],
    });
  }, async ({ read, opts }) => find('check', await read(), opts));

  actual['check.otherGap'] = await withFindEnv((all) => {
    all.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify({
      confirmed: true, confirmedNoPriorHistory: false, sources: ['old log'], from: '', to: '',
      gaps: ['Not read: old log'], undated: [],
    });
  }, async ({ read, opts }) => find('check', await read(), opts));

  actual['check.coveredOpenList'] = await withFindEnv(null, async ({ read, opts }) => find('check', await read(), opts));

  actual['check.coveredFollowingOnApprovedList'] = await withFindEnv((all) => {
    all.Profile.push({
      key: `batch/${ids.batch}`, scope: '', source: 'tapjob', updatedAt: NOW,
      value: JSON.stringify({ listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.A, 'r']] }, count: 1, ready: true }),
    });
    all.Applications = [applicationRecord('A', 'submitted', { applicationId: ids.app.A, jobId: ids.job.A, batchId: ids.batch })];
  }, async ({ read, opts }) => find('check', await read(), opts));

  actual['searches.multiSystem'] = find('searches', {
    employers: [
      { employer: 'Alpha Co', url: 'https://job-boards.greenhouse.io/alphaco/jobs/1' },
      { employer: 'Beta Co', url: 'https://jobs.lever.co/betaco/2' },
      { employer: 'Gamma Co', url: 'https://jobs.ashbyhq.com/gammaco/3' },
      { employer: 'Delta Co', url: 'https://careers.deltaco.example/4' },
    ],
    from: '2026-01-01', known: '2026-06-01', first: null, now: NOW,
  });

  actual['searches.unknownDate'] = find('searches', {
    employers: [
      { employer: 'Alpha Co', url: 'https://job-boards.greenhouse.io/alphaco/jobs/1' },
      { employer: 'Beta Co', url: 'https://jobs.lever.co/betaco/2' },
    ],
    from: null, known: null, first: null, now: NOW,
  });

  {
    const world = createWorld({ steps: batch, change: openList() });
    try {
      await startRun(world, ids.run);
      const off = await world.step('offer', { listId: ids.list });
      actual['offer.ok'] = { ok: off.ok, count: off.count, left: off.left, screen: off.screen };
    } finally {
      world.cleanup();
    }
  }
  for (const [key, change] of [
    ['offer.mailGapRefusal', (r) => { r.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify({ confirmed: true, confirmedNoPriorHistory: false, sources: [], from: '', to: '', gaps: ['Sent mail and receipts not fully checked'], undated: [] }); }],
    ['offer.otherGapRefusal', (r) => { r.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify({ confirmed: true, confirmedNoPriorHistory: false, sources: ['old log'], from: '', to: '', gaps: ['Not read: old log'], undated: [] }); }],
    ['offer.nothingApprovable', (r) => { for (const j of r.Jobs) j.history = [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }]; }],
  ]) {
    const world = createWorld({ steps: batch, change: openList(change) });
    try {
      await startRun(world, ids.run);
      actual[key] = await world.step('offer', { listId: ids.list });
    } finally {
      world.cleanup();
    }
  }

  actual['find.report.covered'] = await withFindEnv(null, async ({ read, opts }) => find('report', await read(), opts));
  actual['find.report.mailGapOnly'] = await withFindEnv((all) => {
    all.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify({
      confirmed: true, confirmedNoPriorHistory: false, sources: [], from: '', to: '',
      gaps: ['Sent mail and receipts not fully checked'], undated: [],
    });
  }, async ({ read, opts }) => find('report', await read(), opts));
  actual['find.report.otherGap'] = await withFindEnv((all) => {
    all.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify({
      confirmed: true, confirmedNoPriorHistory: false, sources: ['old log'], from: '', to: '',
      gaps: ['Not read: old log'], undated: [],
    });
  }, async ({ read, opts }) => find('report', await read(), opts));
  {
    const world = createWorld({ steps: batch });
    try {
      const rep = await world.step('report', { mode: 'here' });
      actual['batch.report'] = { ok: rep.ok, screen: rep.screen, earlier: rep.earlier, questions: rep.questions };
    } finally {
      world.cleanup();
    }
  }

  for (const [key, view, change] of [
    ['status.summary.covered', 'summary', null],
    ['status.needs.covered', 'needs', null],
    ['status.summary.mailGapOnly', 'summary', (all) => { all.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify({ confirmed: true, confirmedNoPriorHistory: false, sources: [], from: '', to: '', gaps: ['Sent mail and receipts not fully checked'], undated: [] }); }],
    ['status.summary.otherGap', 'summary', (all) => { all.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify({ confirmed: true, confirmedNoPriorHistory: false, sources: ['old log'], from: '', to: '', gaps: ['Not read: old log'], undated: [] }); }],
  ]) {
    actual[key] = await withFindEnv(change, async ({ read, lockRoot }) => {
      const inp = await read();
      return statusScreen({ view, now: inp.now, binding: inp.binding, accounts: inp.accounts, file: inp.file, tabs: inp.tabs }, { lockRoot });
    });
  }

  for (const [key, expected] of Object.entries(EXPECTED_OUTPUTS_B1A5420)) {
    assert.deepEqual(actual[key], expected, `v1 output parity mismatch for ${key}`);
  }
});
