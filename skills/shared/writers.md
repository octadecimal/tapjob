# Writers, locks and recovery

A Sheet lock alone cannot stop two simultaneous starts. So one installation is
the writer, and everything else only reads.

## Before every write or external action

Also after every wait:

1. The local binding and the Sheet agree on `writerDevice` and `writerEpoch`
   (`checkWriter`), and the account and Sheet checks pass. A missing identifier
   never matches.
2. This run holds the local lock and the Sheet lock.

To start a run: `acquireLocalLock`, then `claimLock`, write `lock`, read it
back and require `holdsLock`. If it shows another run, stop and release only
the local lock. Refresh with `heartbeat` between actions and during waits.
Release only a matching lock. Stop all writes and actions on lost access, a
lock that is no longer this run's, or a failed check.

Setup, before a binding exists, runs once under the owner's supervision.

## Stale locks

After 15 minutes without a heartbeat a lock is stale. It still refuses every
claim until its own run stops it. Otherwise show the last activity. A person verifies that the old run has stopped,
and its attempts are reconciled, before the lock is cleared. If that cannot be
verified, stay read-only. A lock that another machine or an earlier writer left is
never cleared from here.

Setup that stops early keeps its local lock while the Sheet may still show its
run, so the two are cleared together. Find's `unlock` frees the local lock in every
case. Repeat it with a good read to clear the one in the Sheet.

Treat a leftover lock on this machine the same way. Its folder's time is its
run's last activity, which every step renews. When both locks are left, the later
activity counts. Take a dead run's local lock with `takeOverLocalLock`, never by
releasing and claiming it: of two runs that try, only one gets it.

## A lost run ID

A run is known only by its `runId`. A new session, or one that lost it, is a new
run and leaves it out. Never guess one or take it from a lock, a file or the
Sheet. The records say where to go on. A lock the lost run left is stale only by
the rules above: the person confirms that run has stopped, and nothing is
written before that or within 15 minutes of its last activity.

## Moving the writer

Only when idle. Turn off the old writer first (`active: false` in its binding),
then `planTransfer`, write the new `writerDevice` and `writerEpoch`, and verify
them from the new machine. Each machine creates its own device ID. Attempts made
on the old machine [cannot be retried](attempts.md#retries) on the new one.

## A lost writer

The owner and the person first establish that old runs and queued actions
cannot resume: recover and stop the device, or verify remote termination and
that its browser and app sessions are invalid. Revoking repository access does
not do this. Check outstanding writes, mail and portals.
`planLostWriterRecovery` refuses until each point is established, and lists the
attempts to mark uncertain. Never promote a reader because of a timeout. The
old machine stays off until enrolled again. A new epoch cannot recall a request
already sent.

## Edits during a run

- The person may untick or remove jobs. Re-read the lock, the job by ID, its
  selection, destination, permissions, history and blockers at the start of
  each application and again just before acting. New selections wait for the
  next batch.
- Sorting, headers, structure and direct edits to managed fields are for idle
  time. Pause on a conflict.
- An edit after the last read can miss the current action. For a guaranteed
  stop, the person pauses the run and waits for it to acknowledge.
