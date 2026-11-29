# Campaign orchestrator (DV-004C)

The durable, local background engine that will run Affiliate Tickets
through Scout → Quill → Pixel → Vera.

**DV-004C builds and proves the infrastructure only.** It contains no
research, scripts, rendering, review, publishing or analytics.

**DV-005A adds the first production handler,** Scout's `scout.research`
([Scout research](scout-research.md)), and the research-only workflow
`scout-research-v1`. See [§16](#16-dv-005a-additions).

- **The full campaign was refused** ("Full campaign automation isn't
  available yet") until automatic versioned result handoffs and frozen media/rights selections passed campaign E2E verification. (Superseded: since DV-006C the automatic campaign is enabled; see [Automatic campaign handoffs](automatic-campaign-handoffs.md).)
  Research-only runs (Scout) are allowed when source retrieval is on,
  scriptwriting-only runs (Quill, DV-005B, `quill-script-v1`) always, and
  video-only runs (Pixel, DV-005C, `pixel-render-v1`) when FFmpeg is ready;
  see [§17](#17-dv-005b-additions) and [§18](#18-dv-005c-additions).
- **Everything is verified with deterministic verification handlers.**
  Their results are labelled as test results everywhere, and they only run
  in isolated test environments.

## Contents

1. [Architecture](#1-architecture)
2. [Data model](#2-data-model)
3. [State machines](#3-state-machines)
4. [Claims, leases and fencing](#4-claims-leases-and-fencing)
5. [Dependencies and retries](#5-dependencies-and-retries)
6. [Pause, resume, cancel](#6-pause-resume-cancel)
7. [Recovery](#7-recovery)
8. [Resource limits and the Pixel boundary](#8-resource-limits-and-the-pixel-boundary)
9. [Frozen inputs and media retention](#9-frozen-inputs-and-media-retention)
10. [Verification handlers](#10-verification-handlers)
11. [API and UI](#11-api-and-ui)
12. [Backups](#12-backups)
13. [Commands](#13-commands)
14. [Tests and evidence](#14-tests-and-evidence)
15. [Limitations and next steps](#15-limitations-and-next-steps)
16. [DV-005A additions](#16-dv-005a-additions)
17. [DV-005B additions](#17-dv-005b-additions)

## 1. Architecture

| Part                             | Responsibility                                                                                                                                                                                             |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Next.js app**                  | Plans runs (`POST …/runs`), records requested state changes (pause/resume/cancel/retry), and reads status. **It never executes tasks.** Nothing starts a worker at import, render or API time.             |
| **PostgreSQL**                   | Holds runs, frozen inputs, the task graph, attempts, leases, results and events. It coordinates claims between workers and survives restarts.                                                              |
| **Worker** (`yarn worker:start`) | A separate Node.js process. It loads `.env.local` (via `@next/env`), claims tasks it has handlers for, heartbeats, retries, records outcomes, and stops safely on SIGINT/SIGTERM. Run as many as you like. |

There is no Redis, BullMQ, Docker or cloud queue: PostgreSQL is the queue.
The code lives in:

- `src/lib/orchestrator/` (pure model and API types);
- `src/server/orchestrator/` (`store.ts` SQL, `worker.ts`, `workflows.ts`
  handlers and graphs, `config.ts`);
- `scripts/worker/`;
- `scripts/orchestrator/`.

### Worker lifecycle

The worker repeats this loop:

1. Recover expired leases.
2. Claim tasks while it has free slots.
3. Run each claimed task's handler, with a heartbeat every lease/3.
4. Commit the outcome with a compare-and-swap.
5. Sleep for the poll interval.

On **SIGTERM/SIGINT** it claims nothing more and waits up to
`DESKVERSE_WORKER_SHUTDOWN_GRACE_MS` (default 20 s) for running handlers.
Anything still running is then aborted and **handed back**: the task returns
to `queued` and the attempt is recorded as `released`, without counting
towards the retry limit. A second signal exits at once; those leases expire
and are recovered.

If PostgreSQL becomes unreachable, the worker keeps trying to renew. When it
can't renew before the lease would run out, it aborts the handler and
**commits nothing** (it fences itself). Commits are retried while the lease
is still held, then abandoned; the task is recovered by lease expiry.

## 2. Data model

Migration `drizzle/0002_campaign_orchestrator.sql`:

| Table                   | Holds                                                                                                                                                                                                | Key rules                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `campaign_runs`         | ticket, ticket_version, request_id (idempotency), mode (`production`/`verification`), workflow, status, pause/cancel request times, started/finished, summary counts, safe error                     | **one unfinished run per ticket** (partial unique index); finished_at set iff finished; status checked |
| `run_product_snapshots` | the frozen input of one product: ticket fields, product fields, references, asset IDs + SHA-256; `schema_version`, `checksum` (SHA-256 of canonical JSON)                                            | **immutable** (trigger refuses UPDATE/DELETE); FK (run, ticket); ≤ 256 KB                              |
| `worker_tasks`          | stage, status, resource class, priority, recovery policy, **idempotency_key** (unique), params, attempts/max_attempts, eligible_at, **lease_owner / lease_expires_at / fence**, failure kind/message | lease present iff running; attempts 1–10; FK (run, ticket) and (snapshot, run)                         |
| `task_dependencies`     | (task, prerequisite) within one run                                                                                                                                                                  | PK prevents duplicates; composite FKs refuse cross-run edges; **a trigger refuses cycles**; immutable  |
| `task_attempts`         | every attempt: number, worker, fence, outcome, message, timings                                                                                                                                      | unique (task, number) and (task, fence)                                                                |
| `task_results`          | **one committed result per task** (the primary key is the task); kind `verification` or (DV-005A) `scout_research`, versioned, ≤ 16 KB                                                               | immutable; a Scout result is a compact reference to its `scout_reports` row                            |
| `run_events`            | what happened, in the same transaction as the change                                                                                                                                                 | unique (run, request_id) makes control requests idempotent                                             |

The DV-004B owner tables are never written by workers. `app_metadata` and
the DV-004B tables are untouched by the migration, which only adds tables.

## 3. State machines

Defined in `src/lib/orchestrator/model.ts`; every transition is enforced
inside a locked transaction.

**Task:**

| From                     | To                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `waiting_dependencies`   | `queued` (every prerequisite completed), `blocked` (a prerequisite didn't succeed), `cancelled`                                         |
| `queued`                 | `running` (claimed), `cancelled`                                                                                                        |
| `running`                | `completed`, `retry_wait` (transient), `failed` (permanent / exhausted), `needs_input`, `cancelled`, `queued` (handed back on shutdown) |
| `retry_wait`             | `running` once `eligible_at` passes, `cancelled`                                                                                        |
| `failed`, `needs_input`  | `queued` (manual retry)                                                                                                                 |
| `blocked`                | `waiting_dependencies` (after an upstream manual retry), `cancelled`                                                                    |
| `completed`, `cancelled` | final                                                                                                                                   |

**Run:**

| From                              | To                                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| `queued`                          | `running` (first claim), `paused`, `cancelled`, or a finished state                              |
| `running`                         | `pausing` / `paused`, `cancelling` / `cancelled`, `completed`, `completed_with_errors`, `failed` |
| `pausing`                         | `paused` (running steps settled), `running` (resumed), `cancelling`/`cancelled`                  |
| `paused`                          | `running` / `queued` (resume), `cancelling` / `cancelled`                                        |
| `cancelling`                      | `cancelled` (running steps acknowledged or their leases expired)                                 |
| `completed_with_errors`, `failed` | `running` (a manual task retry reopens it)                                                       |
| `completed`, `cancelled`          | final                                                                                            |

How a run ends, once nothing is running:

- **completed:** every task completed;
- **completed_with_errors:** some tasks completed and some didn't;
- **failed:** none completed.

## 4. Claims, leases and fencing

A claim is one transaction:

1. `pg_advisory_xact_lock` serialises all claims, so per-class capacity
   counts are exact across processes.
2. Count running tasks per resource class, and keep the classes that have
   room.
3. Pick the oldest eligible task. It must satisfy all of:
   - status `queued`, or `retry_wait` with `eligible_at` passed;
   - the run is `queued`/`running`;
   - **every prerequisite completed** (re-checked here);
   - the stage has a handler in this worker;
   - the product has no other task running (fairness).

   Order is priority, then `eligible_at`, so products advance
   breadth-first and none can monopolise slots.

4. Lock the run row, then compare-and-swap the task to `running`, which:
   - increments `attempts`;
   - increments **`fence`** (the fencing token);
   - sets `lease_owner` and `lease_expires_at`;
   - inserts a `task_attempts` row.

**Compare-and-swap rules:**

- **Lock order is always run → task**, for claims, commits, recovery and
  controls, so they can't deadlock.
- **Heartbeats** extend the lease only where
  `(id, fence, lease_owner, status='running')` matches and the lease hasn't
  expired.
- **Every finalisation** (complete, fail, cancel acknowledgement, release)
  has the same condition and locks the run first.
- A worker whose lease expired, was re-claimed or was cancelled therefore
  **can't commit**. Its late result is refused and recorded as a
  `task_stale_result_refused` event.

Timings use `clock_timestamp()` (real time), not the transaction's start
time.

**Delivery guarantee:**

- **Execution is at-least-once.** A handler can run again after a crash.
- **Committed results are effectively-once.** `task_results` is keyed by
  task, results are immutable, and a completed task is final, so it never
  reruns.
- Handlers get a stable `idempotencyKey` (`<run>:<product>:<stage>`) for
  their side effects.
- Exactly-once execution of external side effects is **not** claimed. That
  is why tasks carry a recovery policy (§7).

## 5. Dependencies and retries

**Dependencies:**

- Each workflow is a validated DAG (`graphProblems` rejects cycles,
  duplicates and missing nodes). PostgreSQL also refuses cyclic or cross-run
  edges.
- A task is queued only when every prerequisite completed.
- When a task fails, needs input or is cancelled, its waiting descendants
  become `blocked` (they never run). Other products' branches continue.

**Retries:**

| Failure                                    | Result                                                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Transient (or an unexpected handler error) | `retry_wait` with backoff `base·2^(n−1)`, capped; after `max_attempts`, `failed` with "Gave up after N attempts. Last error: …" |
| Permanent                                  | `failed` at once                                                                                                                |
| Missing input                              | `needs_input`                                                                                                                   |

- **Defaults:** 3 attempts, 2 s base, 60 s maximum. All are configurable
  within bounds; at most 10 attempts.
- **Manual retry** (`…/tasks/:id/retry`) re-queues a failed or needs-input
  task with fresh attempts (up to the cap of 10), unblocks its descendants,
  and reopens a finished-with-errors run.

## 6. Pause, resume, cancel

- **Pause:** stops new claims at once. Running steps are allowed to finish
  and commit (`pausing`), then the run is `paused`. Completed results are
  kept. **Resume** returns it to `running` (or `queued` if nothing had
  started).
- **Cancel:**
  1. Every task that isn't running is cancelled immediately.
  2. Running tasks are signalled through their next heartbeat. The handler
     is aborted, and the worker acknowledges, which marks the task
     cancelled.
  3. If a worker is gone, lease expiry cancels its task.
  4. The run is `cancelling` until then, and `cancelled` after. A result
     arriving after cancellation is refused.
- **Idempotent controls:** each control request carries a `requestId`;
  repeating it changes nothing. Invalid transitions answer 409.

## 7. Recovery

On every poll, workers recover tasks whose lease expired (crashed, hung or
disconnected workers). An interrupted task is **never** marked successful:

| Situation                                                                          | Recovered to                                                  |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Run is cancelling                                                                  | `cancelled`                                                   |
| Recovery policy `retry` (safe to repeat)                                           | `retry_wait` (backoff), or `failed` if attempts are exhausted |
| Recovery policy `inspect` (side effects may have happened, e.g. future publishing) | `needs_input`: the owner checks before retrying               |

- **Completed tasks are untouched by recovery.** On restart, queued and
  retry-wait tasks are simply claimed again.

## 8. Resource limits and the Pixel boundary

| Class     | Default (all workers together) | Setting                                       |
| --------- | ------------------------------ | --------------------------------------------- |
| `general` | 3                              | `DESKVERSE_ORCHESTRATOR_GENERAL_LIMIT` (1–16) |
| `cpu`     | 2                              | `DESKVERSE_ORCHESTRATOR_CPU_LIMIT` (1–8)      |
| `render`  | **1, always**                  | not configurable                              |

Per worker process: `DESKVERSE_WORKER_SLOTS` (default 3). Per product: one
running task at a time.

**Pixel Studio** keeps its in-process queue (1 active, 3 waiting, files on
disk) and still works without PostgreSQL. The `render` class limits
render-class _tasks_ to one at a time across workers.

**Machine-wide FFmpeg serialisation (DV-005C)** comes from the render gate
in `src/server/video/render-gate.ts`, not from PostgreSQL. It is an
OS-level `flock(2)` on `<data>/locks/render.lock`, shared by Pixel Studio
and every worker, and inherited by FFmpeg so that an orphaned render keeps
it held. Pixel Studio must keep working with PostgreSQL down, so a
database lock can't be the guard. Real-FFmpeg tests show at most one
render at a time across Studio/Studio, Studio/ticket, ticket/ticket and
five processes, including through SIGKILL. See
[Pixel ticket production](pixel-ticket-production.md#render-gate-one-ffmpeg-render-per-computer).

## 9. Frozen inputs and media retention

**Freezing:** `planRun` runs in one transaction under the ticket's row lock
(the same lock DV-004B's edits take). It:

1. checks the ticket is Ready and at the requested `ticketVersion`, with no
   unfinished run;
2. copies every product (fields, references, asset IDs with size and
   SHA-256) into immutable snapshots;
3. creates the task graph.

A failure anywhere rolls all of it back (tested).

**Later edits:**

- Editing the ticket afterwards is allowed and changes no snapshot.
- As before, edits return a Ready ticket to Draft. The run keeps using its
  frozen copy, and the UI says so.

**Retention while a run is unfinished** (queued, running, pausing, paused,
cancelling):

- **removing a snapshotted product or attachment answers 409** ("part of a
  workflow run that hasn't finished");
- **archiving the ticket answers 409**;
- products added after the run started aren't part of it and stay
  removable.

**Finished runs** (completed, completed with errors, failed, cancelled)
release the media: files can then be removed. The snapshot keeps its
metadata and checksums, but not the bytes. A future handler that needs media
after its run ends must keep its own copy.

## 10. Verification handlers

**The `verification-v1` workflow:**

- Per product: four steps, collect → compute → exclusive → confirm, using
  the general, cpu, render and general classes.
- Each step waits a bounded time (cancellable), then returns a digest of
  its frozen input, labelled _"Deterministic orchestration verification
  only: not research, a script, a video or a review."_
- Faults can be injected per product and step: transient ×N, permanent,
  needs-input.

**Where they run:** they load only when
`DESKVERSE_ORCHESTRATOR_VERIFICATION=1` **and** the database is a guarded
test database (`deskverse_test`, `deskverse_test_*`, a test role). A worker
asked to load them on the development database refuses to start, and the
API refuses verification runs there.

## 11. API and UI

Local-only, strict JSON (unknown keys refused), no-store, ownership checked
on every nested route (run ∈ ticket, task ∈ run):

| Route                                              | Body                                                           | Notes                                                                                                                                                    |
| -------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/tickets/:id/runs`                        |                                                                | `{ availability, runs }`                                                                                                                                 |
| `POST /api/tickets/:id/runs`                       | `{ requestId, ticketVersion, mode, workflow?, verification? }` | `workflow: "scout-research-v1"` → research (DV-005A); full campaign (`campaign-v1`, the production default) → **503 capability-unavailable**; idempotent |
| `GET /api/tickets/:id/runs/:runId`                 |                                                                | run, products with tasks, events                                                                                                                         |
| `POST …/runs/:runId/pause` · `/resume` · `/cancel` | `{ requestId }`                                                | 409 when not valid in the current state                                                                                                                  |
| `POST …/runs/:runId/tasks/:taskId/retry`           | `{ requestId }`                                                | failed / needs-input tasks only                                                                                                                          |

The ticket workspace's **Workflow** section shows:

- availability, stating plainly that the full campaign isn't available yet
  and which milestones add it (research-only runs start from the Scout
  Research section and appear here as "Research run (Scout only)");
- the latest run's persisted status, progress, steps per product, errors
  and task history, plus earlier runs;
- Pause, Resume, Cancel and Retry, only when valid;
- a **Start verification run (test only)** button, only in the test
  environment.

It refreshes every 2 s while a run is unfinished. There is no full-campaign
start button.

## 12. Backups

- **Included automatically.** All orchestrator data is in PostgreSQL, so it
  is part of the offline backup (format 2 unchanged), and no new files are
  written.
- **Leases after a restore.** `db:restore` marks every restored `running`
  lease as expired. No old worker identity can resume ownership, and new
  workers recover those tasks under the normal rules.
- **Tested:** backup → isolated restore, the old lease refused, recovery,
  the run completed, and the restored result not redone.

## 13. Commands

```bash
yarn worker:start          # run a worker (Ctrl-C stops it safely); run several for more capacity
yarn worker:check          # read-only: config, database, schema, handlers, run/task counts
yarn orchestrator:verify   # the 10-product multi-process crash verification on a scratch test database
```

| Setting (environment)                  | Range       | Default                   |
| -------------------------------------- | ----------- | ------------------------- |
| `DESKVERSE_WORKER_SLOTS`               | 1–16        | 3                         |
| `DESKVERSE_WORKER_LEASE_MS`            | 500–600 000 | 30 000                    |
| `DESKVERSE_WORKER_POLL_MS`             | 50–60 000   | 1 000                     |
| `DESKVERSE_WORKER_SHUTDOWN_GRACE_MS`   | 0–120 000   | 20 000                    |
| `DESKVERSE_ORCHESTRATOR_GENERAL_LIMIT` | 1–16        | 3                         |
| `DESKVERSE_ORCHESTRATOR_CPU_LIMIT`     | 1–8         | 2                         |
| `DESKVERSE_ORCHESTRATOR_MAX_ATTEMPTS`  | 1–10        | 3                         |
| `DESKVERSE_ORCHESTRATOR_RETRY_BASE_MS` | 10–60 000   | 2 000                     |
| `DESKVERSE_ORCHESTRATOR_RETRY_MAX_MS`  | 10–600 000  | 60 000                    |
| `DESKVERSE_ORCHESTRATOR_VERIFICATION`  | `1`         | off (test databases only) |

On the development database in DV-004C, `worker:start` has no handlers: it
recovers leases and waits.

## 14. Tests and evidence

| Suite                                               | What                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tests/orchestrator.test.ts`                        | DAG validation, cycles, state transitions, dependency verdicts, retry/backoff, leases/fencing, progress, handlers, config bounds, verification gate                                                                                                                                                                                                                                        |
| `tests/db/orchestrator.db.test.ts`                  | atomic planning (and rollback), idempotency, one active run under concurrency, stale versions, immutable snapshots, retention 409s, competing claims, capacity, fencing (stale worker refused), cycles and cross-run edges, 10 products with in-process workers, blocking, exhaustion, manual retry, pause/resume/cancel, graceful hand-back, cross-ticket rejection, reconnection, outage |
| `tests/db/orchestrator-crash.db.test.ts`            | the multi-process crash scenario (below)                                                                                                                                                                                                                                                                                                                                                   |
| `tests/db/backup-orchestrator.db.test.ts`           | backup/restore with runs, snapshots, tasks and results; old leases recovered, not resumed                                                                                                                                                                                                                                                                                                  |
| `e2e/tickets-workflow.spec.ts` (`yarn test:e2e:db`) | the Workflow section with a real worker process: availability, verification run, controls, failure and retry, retention, outage, 360 px                                                                                                                                                                                                                                                    |

**The crash scenario** (`yarn orchestrator:verify` and the crash test) is a
deterministic orchestration verification, not AI content:

- **Setup:** a scratch database; 10 products × 4 steps; three worker
  processes.
- **Faults:** permanent (product 3), transient ×2 (product 5), needs-input
  (product 7).
- **Interruptions:** mid-task, worker A gets **SIGTERM** (graceful, 200 ms
  grace) and worker B gets **SIGKILL**; both are restarted.

It checks:

- the run ends `completed_with_errors`;
- the 8 independent products complete;
- the failing products block only their own later steps;
- product 5 succeeds on attempt 3;
- one result per completed task (35 of 35), none duplicated, and no
  completed task runs again;
- dependents start only after prerequisites succeed;
- the SIGTERM task is `released`, then succeeds elsewhere;
- the SIGKILL task shows `lease_expired`, then succeeds elsewhere;
- render steps never overlap, general ≤ 3 and cpu ≤ 2 across processes.

## 15. Limitations and next steps

- **Three production handlers (Scout, Quill, Pixel).** The full campaign was
  refused until DV-006A (Vera) and the DV-006C handoffs.
- **The Workflow section polls** (every 2 s) rather than receiving pushed
  updates.
- **Worker identities are per process** (`worker-<pid>-<random>`). Since
  DV-005A workers check in to `orchestrator_workers` (informational only,
  shown by `yarn worker:check`, `yarn scout:check` and the UI); there is no
  worker dashboard.
- **Claims are serialised by one advisory lock.** That's ample locally, but
  not designed for hundreds of workers.

## 16. DV-005A additions

- **Explicit workflow selection.** `planRun` takes `workflow` and validates
  it: it must exist, match the run's mode and be available here
  (`availableWorkflows`, derived from the registered production handlers).
  Defaults: verification → `verification-v1`, production → `campaign-v1`
  (refused). A research run needs at least one product with a usable
  reference. Idempotency, version checks and one unfinished run per ticket
  are unchanged.
- **`scout-research-v1`:** one `scout.research` task per product
  (`general`, recovery `retry`), no other stages.
- **Deliverables.** A handler may return a `deliverable` with its
  completion. `completeTask` runs `deliverable.persist` **inside the
  completion transaction, after the lease/fence check and before the task
  becomes completed**, then stores the compact reference it returns in
  `task_results` (kind `scout_research`). A crash or error rolls back
  everything; a stale worker is refused before anything is written (and
  the database refuses research rows from anyone but the current lease
  holder).
- **Commit refusals.** The worker retries a commit only for connection
  errors (lost connection, shutdown, overload, deadlock). A commit the
  database refuses (constraint, data or SQL error) isn't retried forever:
  the task is recorded as a permanent failure ("refused by a database
  check").
- **Retry-After.** A transient failure may carry `retryAfterMs`; the retry
  is scheduled no sooner than that (capped at 15 minutes) and no sooner
  than the normal backoff. Failure details (≤ 3 KB, e.g. each source's
  problem) are stored in the task's run event.
- **Handler context:** `maxAttempts` is passed to handlers, so the last
  attempt can give a final answer instead of another transient failure.
- **Worker check-ins** (`orchestrator_workers`): every ≤ 5 s, removed on a
  clean stop, cleared after a restore; "running" means seen in the last
  15 s. Never used for claiming.

## 17. DV-005B additions

- **`quill-script-v1`:** one `quill.script` task (`cpu`, recovery
  `retry`) per **selected** product, from an explicitly chosen Scout
  report. `planRun` takes `scripts: [{ productId, reportId }]` and, in the
  same transaction, verifies each report (ticket and product ownership,
  recomputed checksum) and that the product's current frozen input is
  identical to the one Scout researched (else `stale-research`, 409). Only
  the selected products get snapshots and tasks.
- **Pinning:** each task's params hold the report's ID, version and
  checksum. The handler re-verifies them at run time; manual retries keep
  them.
- **Deliverable:** `quill_script` results via the same transactional
  `deliverable.persist` as Scout; `task_results` holds a compact reference.
- **Handler context** now includes `ticketId`.
- `currentProductSnapshots()` builds the frozen input a run would get now
  (used by planning and by the "is this research still current?" check).
- The full campaign message now names only Pixel (DV-005C) and Vera
  (DV-006A).

## 18. DV-005C additions

- **`pixel-render-v1`:** one `pixel.render` task (resource class
  `render`, recovery `retry`) per **selected** product. `planRun` takes
  `renders: [{ productId, scriptId, assetIds, rightsAcknowledged? }]`.
- **Planning hooks:** `PlanInput.prepare` validates each choice against
  the frozen snapshot and returns the task params. `onTask` writes the
  render manifest (`pixel_render_jobs`) in the same transaction. Stale
  scripts or images give `stale-research` (409), with the steps to fix
  them.
- **Fencing:** `HandlerContext` now includes `fence`. Pixel fences its
  progress writes with it, and the deliverable trigger refuses a stale
  fence.
- **Deliverable:** `pixel_video` results (`task_results.kind`) via the
  same transactional `deliverable.persist`. The video record is
  `pixel_deliverables` (immutable, versioned per product).
- **Failures:**
  - FFmpeg timeouts and render failures are transient;
  - verification failures are permanent;
  - changed or missing images need input;
  - cancelling stops FFmpeg and releases the gate.
- **Worker:** registers `pixel.render` when FFmpeg is found. It shares
  the render gate with Pixel Studio under `DESKVERSE_DATA_DIR`.
- The full campaign message now names only Vera (DV-006A).
- Details: [Pixel ticket production](pixel-ticket-production.md).

## DV-006A: Vera and the campaign readiness gate

`vera-review-v1` registers a production `vera.review` task for each explicitly
chosen finished video. Its frozen `veraPin` identifies the exact deliverable,
script, report, snapshot, manifest and rights. `deliverable.persist` atomically
commits `vera_reviews`, ordered `vera_findings`, compact `task_results` and task
completion under the current fence. A negative QA verdict still completes a
successfully recorded task. No second queue is added.

At DV-006A, all four handlers existing did not make `campaign-v1` executable. The separate
`CAMPAIGN_READY` gate remained false (DV-006C set it to true), and `selectWorkflow` refuses production
campaign planning regardless of caller availability flags. Dependency promotion
currently queues descendants without resolving upstream results. Missing work:
Scout report → Quill pin, Quill script → Pixel immutable manifest from approved
frozen images/rights, Pixel deliverable → Vera pin; transactional ownership and
idempotency checks at each boundary; real multiprocess campaign verification.
See the [full handoff audit and recovery rules](vera-quality-assurance.md).

## Automatic campaigns

The campaign adds transactional dependent pins to the existing completion path. Each product keeps its own chain and uses the same run controls.
See [Automatic campaign handoffs](automatic-campaign-handoffs.md).
