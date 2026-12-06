---
name: paid-run
description: Run one of the scripts that call paid APIs (probe, probe:marks, probe:erase, probe:wording, eval, eval:router, reimagine-seeds, style-thumbs, compare:probe-edits), with the cost agreed first.
disable-model-invocation: true
---

# Paid run

These scripts spend real money on Singular or fal. Follow the steps in order.

1. Name the script and what it will cost, from README "Scripts that make real calls". For `npm run eval`, run `npm run eval -- --dry-run` first (it calls nothing) and quote the plan it prints, including what this run id has spent so far.
2. Wait for an explicit yes. A yes covers that one run, not the next one.
3. Run from the repo root (the scripts run in apps/api and read the root `.env`) on a machine whose network reaches Singular and fal and whose `.env` has the keys. Don't open or print `.env` to check: each script stops at once with `... is not set in .env` when a key it needs is missing.
4. Try it against the mocks first if the code changed since the last real run: `npm run mock-singular`, then run with `SINGULAR_BASE_URL=http://127.0.0.1:4010/v1 SINGULAR_API_KEY=test-key FAL_QUEUE_URL=http://127.0.0.1:4011 FAL_KEY=test-fal-key`. Do this in a copy of the repo so the mock results don't overwrite apps/api/evals/results or apps/api/seed/.
5. Run it. Exit code 0 is a clean run, 2 means it finished and wrote its report but some items failed, 1 means it stopped (the message says why). `eval` resumes on the same day without paying twice; `EVAL_MAX_USD` caps it (default 2.10).
6. Report what it spent (each script prints it) and what changed: apps/api/evals/results/*.json, apps/web/public/evals/<run>/, apps/web/public/styles/, or apps/api/seed/reimagine.json. New remakes in apps/api/seed/reimagine.json stay hidden until someone compares them by eye and marks one under `checked`.
