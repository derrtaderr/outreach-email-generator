// System approval at the queue and at handoff: a person approves the system once, code checks every
// draft after that, and nothing in this mode ever waits for a person.

import test from 'node:test';
import assert from 'node:assert/strict';

import { queue } from '../src/stages/queue.mjs';
import { handoff } from '../src/stages/handoff.mjs';
import { Ledger } from '../src/ledger.mjs';
import { createContext, fixtureClock, recordedFetcher } from '../src/context.mjs';
import { computeDraftHash } from '../src/draft-hash.mjs';
import { executeFixtureRun, buildReplayRun } from '../src/runner.mjs';
import { runPipeline } from '../src/kernel.mjs';
import { defaultConfig } from '../src/config.mjs';
import { approvedFixtureRun, perDraftFixtureRun } from './helpers/approval.mjs';

const NOW = 'system-aaaaaaaaaaaaaaaa';
const OLD = 'system-bbbbbbbbbbbbbbbb';

function lead(overrides = {}) {
  const base = {
    lead_id: 'lead-abc123456789',
    company: { name: 'Acme Robotics', domain: 'acme.test' },
    contact: { name: 'Dana Ruiz', email: 'dana@acme.test' },
    claims: [],
    citations: ['https://directory.test/company/acme.test'],
    score: { total: 88, factors: [] },
    route: { band: 'priority', owner: 'ae', play: 'problem-first', reason: 'x' },
    draft: { to: 'dana@acme.test', subject: 'A question', body: 'Hi Dana, who owns the handoff?', template: 'problem-first', claim_refs: [] },
    gate: { violations: [], rules_run: [] },
    ...overrides,
  };
  return { ...base, draft_hash: computeDraftHash(base.draft) };
}

const approvalOf = (system_version, overrides = {}) => ({
  system_version, mode: 'fixture', decision: 'approve', by: 'dana.reviewer', at: '2026-03-01T08:55:00.000Z', ...overrides,
});

function makeCtx(queueConfig = {}) {
  return createContext({
    ledger: new Ledger(),
    clock: fixtureClock({ start: '2026-03-01T09:00:00.000Z', stepMs: 1000 }),
    fetch: recordedFetcher({}),
    config: { mode: 'fixture', queue: queueConfig, handoff: { adapter: 'dry-run-json' } },
    run_id: 'run-test',
  });
}

const system = (approvals = [], version = NOW, rest = {}) => ({ approval: 'system', system: { version, approvals }, ...rest });

test('system approval is the shipped default, and nothing is approved in it', () => {
  assert.equal(defaultConfig.queue.approval, 'system');
  assert.deepEqual(defaultConfig.queue.approvals, []);
  assert.equal(defaultConfig.queue.system, undefined);
});

test('nothing approved: the draft stops, and does not wait for a person', async () => {
  const result = await queue.run(lead(), makeCtx(system()));
  assert.equal(result.status, 'REFUSE');
  assert.deepEqual(result.reason_codes, ['SYSTEM_NOT_APPROVED']);
  assert.ok(result.evidence_refs.includes(`system:${NOW}`), 'the ledger says which version was stopped');
});

test('a config that never mentions approval is closed, not open and not per-draft', async () => {
  const approved = lead();
  const result = await queue.run(approved, makeCtx({
    system: { version: NOW, approvals: [] },
    approvals: [{ draft_hash: approved.draft_hash, lead_id: approved.lead_id, decision: 'approve', by: 'x', at: 'y' }],
  }));
  assert.deepEqual(result.reason_codes, ['SYSTEM_NOT_APPROVED'], 'an old per-draft approval does not approve a system');
});

test('an approved version lets a checked draft through with no person involved', async () => {
  const subject = lead();
  const result = await queue.run(subject, makeCtx(system([approvalOf(NOW)])));
  assert.equal(result.status, 'PASS');
  assert.equal(result.entries.some((entry) => entry.actor === 'human'), false, 'the ledger does not claim a person read it');
  const entry = result.entries.find((e) => e.reason_codes.includes('SYSTEM_APPROVED'));
  assert.equal(entry.system_version, NOW);
  assert.equal(entry.by, 'dana.reviewer');
  assert.equal(entry.at, '2026-03-01T08:55:00.000Z');
  assert.equal(entry.draft_hash, subject.draft_hash);
});

test('a different version stops everything with its own reason, naming both versions', async () => {
  const result = await queue.run(lead(), makeCtx(system([approvalOf(OLD)])));
  assert.equal(result.status, 'REFUSE');
  assert.deepEqual(result.reason_codes, ['SYSTEM_VERSION_CHANGED']);
  assert.match(result.detail, new RegExp(OLD));
  assert.match(result.detail, new RegExp(NOW));
});

test('a record that is not a complete approval approves nothing', async () => {
  for (const overrides of [{ decision: 'maybe' }, { decision: undefined }, { by: '' }, { by: undefined }, { at: undefined }]) {
    const result = await queue.run(lead(), makeCtx(system([approvalOf(NOW, overrides)])));
    assert.equal(result.status, 'REFUSE', JSON.stringify(overrides));
    assert.deepEqual(result.reason_codes, ['SYSTEM_NOT_APPROVED']);
  }
});

test('a missing version, a wrong-shaped store and an unknown mode all REFUSE with QUEUE_ERROR', async () => {
  for (const config of [
    { approval: 'system' },
    { approval: 'system', system: { version: undefined, approvals: [approvalOf(undefined)] } },
    { approval: 'system', system: { version: NOW, approvals: { [NOW]: 'approve' } } },
    { ...system([approvalOf(NOW)]), approval: 'off' },
    { ...system([approvalOf(NOW)]), approval: null },
  ]) {
    const result = await queue.run(lead(), makeCtx(config));
    assert.equal(result.status, 'REFUSE');
    assert.deepEqual(result.reason_codes, ['QUEUE_ERROR'], JSON.stringify(config));
  }
});

test('a draft that changed after it was composed still refuses under an approved system', async () => {
  const result = await queue.run({ ...lead(), draft_hash: 'draft-0000000000000000' }, makeCtx(system([approvalOf(NOW)])));
  assert.deepEqual(result.reason_codes, ['DRAFT_HASH_MISMATCH']);
});

// --- a person's no still counts -----------------------------------------------------------

const rejection = (subject, overrides = {}) => ({
  draft_hash: subject.draft_hash, lead_id: subject.lead_id, decision: 'reject', by: 'dana.reviewer', at: '2026-03-01T08:56:00.000Z', ...overrides,
});

test('a recorded rejection beats an approved system', async () => {
  const subject = lead();
  const result = await queue.run(subject, makeCtx(system([approvalOf(NOW)], NOW, { approvals: [rejection(subject, { note: 'open opportunity' })] })));
  assert.equal(result.status, 'REFUSE');
  assert.deepEqual(result.reason_codes, ['REJECTED_BY_HUMAN']);
  assert.match(result.detail, /open opportunity/);
});

test('a lead rejected on an earlier draft stops rather than going out reworded', async () => {
  const subject = lead();
  const reworded = lead({ draft: { ...subject.draft, body: 'Hi Dana, the same pitch in other words.' } });
  const result = await queue.run(reworded, makeCtx(system([approvalOf(NOW)], NOW, { approvals: [rejection(subject)] })));
  assert.equal(result.status, 'REFUSE');
  assert.deepEqual(result.reason_codes, ['LEAD_REJECTED_EARLIER']);
});

test('a decision naming another lead, or one nobody can read, stops with a code and never waits', async () => {
  const subject = lead();
  const run = (record) => queue.run(subject, makeCtx(system([approvalOf(NOW)], NOW, { approvals: [record] })));
  const crossed = await run(rejection(subject, { lead_id: 'lead-someone-else' }));
  assert.deepEqual([crossed.status, ...crossed.reason_codes], ['REFUSE', 'APPROVAL_LEAD_MISMATCH']);
  const unreadable = await run(rejection(subject, { decision: 'maybe' }));
  assert.deepEqual([unreadable.status, ...unreadable.reason_codes], ['REFUSE', 'DECISION_UNREADABLE']);
});

// --- handoff re-asks ------------------------------------------------------------------------

async function queued(config) {
  return (await queue.run(lead(), makeCtx(config))).output;
}

test('handoff exports a system-approved draft and says it was the system that was approved', async () => {
  const config = system([approvalOf(NOW)]);
  const result = await handoff.run(await queued(config), makeCtx(config));
  assert.equal(result.status, 'PASS');
  assert.equal(result.output.handoff.sent, false);
  assert.equal(result.output.handoff.artifact.approval_scope, 'system');
  assert.equal(result.output.handoff.artifact.system_version, NOW);
  assert.equal(result.output.handoff.artifact.approved_by, 'dana.reviewer');
});

test('handoff re-checks the system approval instead of trusting the lead it was handed', async () => {
  const passed = await queued(system([approvalOf(NOW)]));
  const code = async (subject, config) => (await handoff.run(subject, makeCtx(config))).reason_codes[0];
  assert.equal(await code(passed, system([])), 'SYSTEM_NOT_APPROVED');
  assert.equal(await code(passed, system([approvalOf(OLD)])), 'SYSTEM_VERSION_CHANGED');
  assert.equal(await code(passed, system([approvalOf(OLD)], OLD)), 'SYSTEM_VERSION_CHANGED', 'the lead was approved under another version');
  assert.equal(await code({ ...passed, draft: { ...passed.draft, body: 'edited after the check' } }, system([approvalOf(NOW)])), 'APPROVAL_HASH_MISMATCH');
  assert.equal(await code({ ...passed, approval: undefined }, system([approvalOf(NOW)])), 'NOT_APPROVED');
});

test('the two kinds of approval never stand in for each other at handoff', async () => {
  const bySystem = await queued(system([approvalOf(NOW)]));
  const perDraft = await handoff.run(bySystem, makeCtx({ approval: 'per-draft', approvals: [] }));
  assert.deepEqual(perDraft.reason_codes, ['NOT_APPROVED']);
  const { scope, ...unscoped } = bySystem.approval;
  const byDraft = await handoff.run({ ...bySystem, approval: unscoped }, makeCtx(system([approvalOf(NOW)])));
  assert.deepEqual(byDraft.reason_codes, ['NOT_APPROVED']);
});

// --- the whole pipeline ------------------------------------------------------------------------

test('a fresh clone hands off nothing: every checked draft stops with SYSTEM_NOT_APPROVED', async () => {
  const { report } = await executeFixtureRun();
  assert.equal(report.summary.PASS, 0);
  assert.equal(report.summary.NEEDS_HUMAN, 0);
  assert.equal(report.leads.filter((l) => l.reason_codes[0] === 'SYSTEM_NOT_APPROVED').length, 3);
  assert.equal(report.leads.some((l) => l.output?.handoff !== undefined), false);
});

test('after one approval the checked drafts go through, the bad ones stop, and none waits', async () => {
  const { report, ledger } = await approvedFixtureRun();
  assert.deepEqual(report.summary, { PASS: 2, REFUSE: 12, NEEDS_HUMAN: 0, total: 14 });
  for (const entry of ledger.entries().filter((e) => e.verdict !== 'PASS')) assert.ok(entry.reason_codes.length > 0);
});

test('editing one template stops every lead until the new version is approved', async () => {
  const { fixtureSystemApproval } = await import('../scripts/record-approvals.mjs');
  const config = { ...defaultConfig, gate: { ...defaultConfig.gate, bannedPhrases: ['act now'] } };
  const { report } = await executeFixtureRun({ config, systemApprovals: [fixtureSystemApproval()] });
  assert.equal(report.summary.PASS, 0);
  assert.equal(report.leads.filter((l) => l.reason_codes[0] === 'SYSTEM_VERSION_CHANGED').length, 3);
});

test('an approval of one mode is never read as an approval of the other', async () => {
  const { fixtureSystemApproval } = await import('../scripts/record-approvals.mjs');
  const { report } = await executeFixtureRun({ systemApprovals: [{ ...fixtureSystemApproval(), mode: 'live' }] });
  assert.equal(report.summary.PASS, 0);
});

test('per-draft approval still works as it did when config asks for it', async () => {
  const { report } = await perDraftFixtureRun();
  assert.deepEqual(report.summary, { PASS: 1, REFUSE: 12, NEEDS_HUMAN: 1, total: 14 });
});

test('a capture made before system approval existed replays as the per-draft run it was', async () => {
  // Its config names no approval mode. Reading that as the new default would report a code change on
  // every run anybody has on disk.
  const { loadFixtures } = await import('../src/runner.mjs');
  const { signals, recordings, approvals } = loadFixtures();
  const { approval, ...oldQueue } = defaultConfig.queue;
  const inputs = {
    config: { ...defaultConfig, queue: { ...oldQueue, approvals } },
    signals, recordings, recordings_seed: {},
    clock: Array.from({ length: 200 }, (_, i) => new Date(Date.parse('2026-03-01T09:00:00.000Z') + i * 1000).toISOString()),
  };
  const built = buildReplayRun(inputs);
  const report = await runPipeline(built);
  assert.deepEqual(report.summary, { PASS: 1, REFUSE: 12, NEEDS_HUMAN: 1, total: 14 });
});
