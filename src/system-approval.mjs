// The system approval store: who approved which system version, when, and what the test batch showed.
//
// The same append-only, hash-chained file format as the per-draft decisions, for the same reason. An
// approval that could be moved to another version by editing a line would approve nothing.
// It lives in the runs directory, so a fresh clone has approved nothing.

import { join } from 'node:path';

import { appendChained, loadChained } from './decisions.mjs';

export const SYSTEM_APPROVALS_FILE = 'system-approvals.jsonl';

export function systemApprovalsPath(runsDir) {
  return join(runsDir, SYSTEM_APPROVALS_FILE);
}

/** The records the queue reads. The test results stay in the store, because no stage decides on them. */
export function loadSystemApprovals(runsDir) {
  return loadChained(systemApprovalsPath(runsDir), 'system approval store').map((entry) => ({
    system_version: entry.system_version,
    mode: entry.mode,
    decision: entry.decision,
    by: entry.by,
    at: entry.at,
  }));
}

export function appendSystemApproval(runsDir, { mode, by, at, note, batch }) {
  if (batch?.ok !== true) throw new TypeError('a system version is approved on a test batch that passed, and this one did not');
  return appendChained(systemApprovalsPath(runsDir), 'system approval store', {
    ts: at,
    run_id: batch.run_id,
    lead_id: '-',
    stage: 'system-approval',
    verdict: 'PASS',
    reason_codes: ['SYSTEM_APPROVED'],
    evidence_refs: [`system:${batch.version}`],
    actor: 'human',
    decision: 'approve',
    system_version: batch.version,
    mode,
    by,
    at,
    ...(note === undefined ? {} : { note }),
    batch: {
      source: batch.source,
      total: batch.results.length,
      results: batch.results.map(({ lead_id, outcome, expected, ok, draft_hash }) => ({
        lead_id, outcome, expected, ok, ...(draft_hash === undefined ? {} : { draft_hash }),
      })),
    },
  });
}
