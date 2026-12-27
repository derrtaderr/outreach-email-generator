// How the tests approve things. Not a test file, so the runner does not execute it on its own.
//
// The repo ships with NOTHING approved, so a test that needs a lead at handoff has to say which kind
// of approval it is standing on. These are the two kinds.

import { executeFixtureRun } from '../../src/runner.mjs';
import { defaultConfig, pipeline } from '../../src/config.mjs';
import { fixtureSystemApproval } from '../../scripts/record-approvals.mjs';

/** The default config with the per-draft option switched on. */
export const perDraftConfig = {
  ...defaultConfig,
  queue: { ...defaultConfig.queue, approval: 'per-draft' },
};

/** The environment variable that switches the CLI to the same option. */
export const PER_DRAFT_ENV = Object.freeze({ SIGNAL_DESK_APPROVAL: 'per-draft' });

/** The fixture corpus under an approved system version. This is the golden run. */
export function approvedFixtureRun(options = {}) {
  const config = options.config ?? defaultConfig;
  const stages = options.stages ?? pipeline;
  return executeFixtureRun({ ...options, systemApprovals: [fixtureSystemApproval({ config, stages })] });
}

/** The fixture corpus with a person deciding on each draft. */
export function perDraftFixtureRun(options = {}) {
  return executeFixtureRun({ ...options, config: perDraftConfig });
}
