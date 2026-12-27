// The test batch a person looks at before approving a system version.
//
// Two batches, two meanings of "passed":
//
//   the fixtures     each one has an expected outcome in fixtures/expected.json. A hostile fixture that
//                    gets through fails the batch, and so does a good one that is refused.
//   your own leads   a live run nobody has approved yet. Every lead in it must have passed every check
//                    and stopped at the queue. One refusal fails the batch, so pick leads you would send to.
//
// A batch that wrote no draft fails too: it shows a person nothing to approve.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { SYSTEM_STOPS } from './approval.mjs';
import { defaultConfig, pipeline } from './config.mjs';
import { computeDraftHash } from './draft-hash.mjs';
import { runPipeline, sortSignals } from './kernel.mjs';
import { isSealed, parseLedger, sealOf, verifyChain } from './ledger.mjs';
import { buildRun, loadFixtures } from './runner.mjs';
import { systemVersion } from './system-version.mjs';

const DRAFTED = 'PASS';

const finished = (batch) => ({
  ...batch,
  ok: batch.results.every((result) => result.ok) && batch.results.some((result) => result.draft !== undefined),
});

/** The recorded fixtures through every stage before the queue, each against its expected outcome. */
export async function fixtureBatch({ config = defaultConfig, stages = pipeline, fixtures = loadFixtures() } = {}) {
  const queueAt = stages.findIndex((stage) => stage.name === 'queue');
  if (queueAt === -1) throw new TypeError('this pipeline has no queue stage, so there is nothing an approval would open');

  const run = buildRun({ fixtures, config, stages: stages.slice(0, queueAt) });
  const { leads } = await runPipeline(run);

  // The kernel processes signals in sorted order and reports them in that order.
  const results = sortSignals(run.signals).map(({ index }, position) => {
    const lead = leads[position];
    const outcome = lead.final_status === 'PASS' ? DRAFTED : lead.reason_codes[0];
    const expected = fixtures.expected[index] ?? 'no expected outcome on file';
    return {
      lead_id: lead.lead_id,
      outcome,
      expected,
      ok: outcome === expected,
      ...(outcome === DRAFTED ? { draft: lead.output.draft, draft_hash: lead.output.draft_hash } : {}),
    };
  });

  return finished({ source: 'fixtures', run_id: run.run_id, version: systemVersion({ config, stages }), results });
}

export class BatchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BatchError';
    this.code = code;
  }
}

/** A finished live run read back as a test batch. Reads the run directory and calls nothing. */
export function runBatch({ dir, run_id, version }) {
  const entries = parseLedger(readFileSync(join(dir, 'ledger.jsonl'), 'utf8'));
  const chain = verifyChain(entries);
  if (!chain.ok) throw new BatchError('TEST_BATCH_UNREADABLE', `the ledger of ${run_id} was edited after it was written: ${chain.reason}`);
  if (!isSealed(entries)) throw new BatchError('TEST_BATCH_UNREADABLE', `${run_id} has no terminal seal, so it is not the record of a finished run`);

  // The last entry a lead has is how it ended.
  const last = new Map();
  for (const entry of entries.slice(0, -1)) last.set(entry.lead_id, entry);

  const results = [...last.values()].map((entry) => {
    const ref = (prefix) => entry.evidence_refs.find((r) => r.startsWith(prefix))?.slice(prefix.length);
    const made = ref('system:');
    if (made !== undefined && made !== version) {
      throw new BatchError(
        'SYSTEM_VERSION_CHANGED',
        `${run_id} was made by ${made} and the system here is now ${version}. The config, a prompt, a rule or ` +
          'the model changed since, so run the test leads again',
      );
    }
    const stopped = entry.stage === 'queue' && SYSTEM_STOPS.includes(entry.reason_codes[0]) && made === version;
    if (!stopped) {
      return { lead_id: entry.lead_id, outcome: entry.reason_codes[0] ?? entry.verdict, expected: DRAFTED, ok: false };
    }
    const draft_hash = ref('draft:');
    return { lead_id: entry.lead_id, outcome: DRAFTED, expected: DRAFTED, ok: true, draft_hash, draft: heldDraft(dir, entry.lead_id, draft_hash) };
  });

  // Two signals can end under one id. Whatever is missing from the list above was not looked at.
  const { total } = sealOf(entries).summary;
  if (results.length !== total) {
    results.push({ lead_id: '-', outcome: `${total - results.length} signal(s) share an id with another`, expected: DRAFTED, ok: false });
  }
  return finished({ source: 'live-run', run_id, version, results });
}

export const HELD_DIR = 'held';
export const heldFilename = (leadId, draftHash) => `${leadId}-${draftHash}.json`;

// The draft a person is shown has to be the draft the ledger says passed the checks.
function heldDraft(dir, leadId, draftHash) {
  const path = join(dir, HELD_DIR, heldFilename(leadId, draftHash));
  if (!existsSync(path)) throw new BatchError('TEST_BATCH_UNREADABLE', `the draft for ${leadId} is missing from ${path}, so it cannot be shown`);
  let draft;
  try {
    draft = JSON.parse(readFileSync(path, 'utf8')).draft;
    if (computeDraftHash(draft) === draftHash) return draft;
  } catch {
    // Falls through to the refusal: an unreadable draft is not the one that was checked either.
  }
  throw new BatchError('TEST_BATCH_UNREADABLE', `the draft in ${path} is not the draft that was checked`);
}
