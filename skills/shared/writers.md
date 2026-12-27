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

Write only what a script returned, as it returned it
([running a step](steps.md#running-a-step)). A trial write is a write.

Setup, before a binding exists, runs once under the owner's supervision.

## Stale locks

After 15 minutes without a heartbeat a lock is stale. It still refuses every
claim until its own run stops it. Otherwise show the last activity. A person verifies that the old run has stopped,
and its attempts are reconciled, before the lock is cleared. If that cannot be
verified, stay read-only. A lock that another machine or an earlier writer left is
never cleared from here.

Setup that stops early keeps its local lock while the Sheet may still show its
run, so the two are cleared together. Find's `unlock` frees the local lock in every
case but one: after a quiet time it answers `again: true` first. Repeat it with a
good read to clear the one in the Sheet.

A run that could not read the Sheet can still end itself on this machine: find's
`unlock`, or `stopped` with `"unread": true`. Its word is kept beside the local locks, so
the lock it left in the Sheet holds up no later run on this machine (`standingLock`).
It counts only for that run, this device and this writer, and only while that run holds
no local lock: taking that again removes the word first, and a run that goes on over
such a lock looks for the word once more when it holds the local lock. No word is
left after `stop` was planned. Then the lock in the Sheet counts until it is cleared.
A run with an open attempt cannot do it.

Treat a leftover lock on this machine the same way. Its folder's time is its
run's last activity, which every step renews. When both locks are left, the later
activity counts. Take a dead run's local lock with `takeOverLocalLock`, never by
releasing and claiming it: of two runs that try, only one gets it.

A quiet run claims its local lock anew in the same way (`renewLocalLock`) and saves
a fresh heartbeat before it saves anything else, so of the run that comes back and
the one that takes over only one goes on. What this cannot stop:

- An answer that a run was given and saves much later. The Sheet has no "only if
  unchanged" save, so it can still land on top of another run's lock or rows.
  Therefore save at once or not at all. A run whose lock was overwritten this way
  refuses its next step.
- Two machines. A local lock says nothing to the other one. No run takes over a
  lock from another machine, but after a writer was moved or recovered, a save the
  old machine had already begun can still land.
- Two data folders under different parent folders. The local lock sits beside the
  data folder, in `<parent>/.tapjob/locks/`, so folders under different parents do
  not share it. Keep one data folder per person per machine and do not run a copy.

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
