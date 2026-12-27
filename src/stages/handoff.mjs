// Stage 8 — handoff.
//
// The open tool never sends mail. It hands a survivor to a pluggable sender interface, and the
// adapters in this repo render files. SMTP, HeyReach and every other transport are non-scope
// and stay that way, in every milestone. See src/adapters.mjs for the contract.
//
// The stage RETURNS the artifact rather than writing it, because stages do no I/O. The CLI is
// what puts bytes on disk, which keeps this stage testable and keeps the write in one place.
//
// Four checks stand between a lead and an export, and all four are re-done here rather than
// trusted from upstream. Handoff is the stage that would ACT, so it re-asks rather than
// assuming it was reached legitimately:
//
//   1. an approval of the kind config asks for       -> else NOT_APPROVED
//   2. in system mode, it is for the version running -> else SYSTEM_NOT_APPROVED, SYSTEM_VERSION_CHANGED
//   3. it is bound to THIS draft's content            -> else APPROVAL_HASH_MISMATCH
//   4. the configured adapter is one we know          -> else UNKNOWN_ADAPTER
//
// Check 3 is the teeth on the M1 review's finding. Only the draft that was approved, or that passed the
// checks of an approved system, is exportable. Editing it afterwards does not carry the approval over.

import { pass, refuse } from '../contract.mjs';
import { computeDraftHash } from '../draft-hash.mjs';
import { adapters, artifactFilename } from '../adapters.mjs';
import { approvalMode, standingApproval, SYSTEM } from '../approval.mjs';

export { adapters };

export const handoff = {
  name: 'handoff',

  run(lead, ctx) {
    if (lead.approval?.decision !== 'approve') {
      return refuse({
        reason: 'NOT_APPROVED',
        detail: 'handoff was reached without a recorded human approval on this lead',
      });
    }

    let draftHash;
    try {
      const queueConfig = ctx.config.queue;
      const bySystem = approvalMode(queueConfig) === SYSTEM;
      if ((lead.approval.scope === SYSTEM) !== bySystem) {
        return refuse({
          reason: 'NOT_APPROVED',
          detail: `this run approves ${bySystem ? 'the system' : 'each draft'}, and the approval on this lead is of the other kind`,
        });
      }
      if (bySystem) {
        const standing = standingApproval(queueConfig.system);
        if (!standing.ok) return refuse({ reason: standing.code, detail: standing.detail });
        if (lead.approval.system_version !== standing.version) {
          return refuse({
            reason: 'SYSTEM_VERSION_CHANGED',
            detail: `this draft passed under ${lead.approval.system_version} and this run is ${standing.version}`,
          });
        }
      }
      draftHash = computeDraftHash(lead.draft);
    } catch (error) {
      return refuse({
        reason: 'HANDOFF_ERROR',
        detail: `handoff could not check the approval on this draft, so it refuses to export it: ${error.message}`,
      });
    }

    // Only approved draft hashes are exportable. An approval that names a different draft is an
    // approval for a different message, however recent it is and whoever signed it.
    if (lead.approval.draft_hash !== draftHash) {
      return refuse({
        reason: 'APPROVAL_HASH_MISMATCH',
        detail:
          `the approval on this lead authorises draft ${lead.approval.draft_hash} and the draft ` +
          `in hand is ${draftHash}; only an approved draft is exportable`,
      });
    }

    const name = ctx.config.handoff?.adapter;
    const adapter = adapters[name];
    if (adapter === undefined) {
      return refuse({
        reason: 'UNKNOWN_ADAPTER',
        detail: `no adapter named "${name}" is registered; falling back to a default would be a send nobody chose`,
      });
    }

    const subject = { ...lead, draft_hash: draftHash };

    return pass({
      output: {
        ...subject,
        handoff: {
          adapter: name,
          sent: false,
          filename: artifactFilename(subject, adapter),
          artifact: adapter.render(subject, ctx),
        },
      },
      evidence_refs: lead.citations,
    });
  },
};
