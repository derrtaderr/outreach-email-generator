// Who approves: the system once, or each draft. And whether the system in hand is approved.
//
// Pure. The queue asks this before it lets a draft through, and handoff asks it again before it
// exports one, so both ask the same question in the same words.

export const SYSTEM = 'system';
export const PER_DRAFT = 'per-draft';

// The codes a draft stops with when it passed every check and the system is not approved.
export const SYSTEM_STOPS = Object.freeze(['SYSTEM_NOT_APPROVED', 'SYSTEM_VERSION_CHANGED']);

const VERSION = /^system-[0-9a-f]{16}$/;

/**
 * The approval mode a queue config names. Absent is SYSTEM, the closed default: with nothing approved
 * it hands off nothing. Anything else unknown throws, because guessing a mode is guessing who approves.
 */
export function approvalMode(queueConfig) {
  const mode = queueConfig?.approval === undefined ? SYSTEM : queueConfig.approval;
  if (mode !== SYSTEM && mode !== PER_DRAFT) {
    throw new TypeError(`queue config approval is ${JSON.stringify(mode)}, and must be "${SYSTEM}" or "${PER_DRAFT}"`);
  }
  return mode;
}

const text = (value) => typeof value === 'string' && value.trim() !== '';

function isApproval(record) {
  return record?.decision === 'approve' && VERSION.test(record.system_version) && text(record.by) && text(record.at);
}

/**
 * { ok: true, version, record } when a person approved this exact version, or
 * { ok: false, version, code, detail }. Throws when it cannot tell what version it is looking at.
 */
export function standingApproval(system) {
  const version = system?.version;
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new TypeError('the run names no system version, so there is nothing an approval could cover');
  }
  if (!Array.isArray(system.approvals)) {
    throw new TypeError('queue config system.approvals must be a list of approval records');
  }

  const approvals = system.approvals.filter(isApproval);
  const record = approvals.findLast((candidate) => candidate.system_version === version);
  if (record !== undefined) return { ok: true, version, record };

  const last = approvals.at(-1);
  if (last !== undefined) {
    return {
      ok: false,
      version,
      code: 'SYSTEM_VERSION_CHANGED',
      detail:
        `${last.by} approved ${last.system_version} at ${last.at}, and this run is ${version}. The config, ` +
        'a prompt, a rule or the model changed, so nothing goes through until this version is approved',
    };
  }
  return {
    ok: false,
    version,
    code: 'SYSTEM_NOT_APPROVED',
    detail: `nobody has approved ${version}, so this draft passed every check and still goes nowhere`,
  };
}
