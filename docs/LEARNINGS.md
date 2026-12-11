# Learnings for agents working on usedtp modules

Short facts that save the next session from rediscovering them. One line each: what happens, what to do, date, how checked.

## Node tests
- A `setTimeout` left running keeps `node --test` alive until it fires. A 30 s timer cost 30 s per test run. Clear timers in `finally`; flush the logger in an `after` hook. (2026-12-11, timed: 37 s to 8 s)
- To find what keeps a test process alive: wrap `setTimeout` from a `--import` file, record stacks for long timers, print the ones still live after the tests end. (2026-12-11)
- `npm test` prints only failures through `test-support/only-failures.mjs`. Use `npm run test:verbose` for the full TAP output. (2026-12-11)
