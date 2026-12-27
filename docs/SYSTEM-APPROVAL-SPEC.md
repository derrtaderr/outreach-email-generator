---
name: System approval
read_by: anyone changing src/stages/queue.mjs, src/system-version.mjs or what counts as a test batch, and the reviewer of feat/system-approval
date: 2026-12-27
status: built
---

# Approve the system once

Before this, a person approved each draft. Now a person approves the system, and code checks each draft.
Per-draft approval stays as an option, `queue.approval: 'per-draft'`.

## The rules

1. Nothing approved means no handoff. The repo ships with nothing approved.
2. An approval covers one system version, in one mode (fixture or live).
3. Under an approved version, a draft that passed every stage goes through. It never waits for a person.
4. A draft that fails stops with its reason code.
5. A different version stops every draft with `SYSTEM_VERSION_CHANGED`.
6. A person's rejection outranks the approval, for the draft it names and for later drafts to that lead.
7. Handoff asks the same questions again before it exports.

## What the version covers

`src/system-version.mjs` hashes the config, the stages, and every file under `src/` except the command
line, the dashboard, terminal printing and the inbound last mile. It covers everything by default and
names what it leaves out, because a thing left out by accident could change with nobody's approval. A test
walks the imports and fails if a stage can reach a file that is left out.

The config leaves out the clock, the lead ceiling, the signing secret and the approvals themselves. The
run's config carries the version, so the run id, the ledger and the replay cover it too.

A comment edit in a rule file moves the version. Telling a comment from a rule needs a parser, and one
mistake in it would let a rule change through.

## What a test batch is

| Batch | Passes when |
|---|---|
| The fixtures (`approve-system`) | Every fixture ends as `fixtures/expected.json` says, hostile ones refused |
| A live run (`approve-system --run <id>`) | Every lead passed every check and stopped at the queue |

Both must have written at least one draft. A live batch is a run that already happened, so the person reads
the drafts before approving and nothing is billed twice. Its ledger chain and seal are checked, it must
have been made by the version being approved, and each draft shown must hash to the one the ledger names.
The ledger is unkeyed, so this stops accidents and edits. It does not stop a person who forges their own run.

## Choices worth knowing

- **Unapproved is REFUSE, not NEEDS_HUMAN.** NEEDS_HUMAN means a person should look at this lead. Here a
  person should look at the system.
- **The queue line has actor `system`.** The artifact, the `eml` headers and the Slack message say the
  system was approved, so nobody reads it as a person having read the draft.
- **Old captures replay as per-draft.** A capture that names no approval mode was made when per-draft was
  the only behaviour.
- **The earned-autonomy hook is gone.** It did nothing, and this replaces it.
- **An unapproved live run is billed.** It has to be, because it is the test batch. `--plan` says so first.
