// Preloaded by every `bun test` run (see the [test] preload in each bunfig.toml).
// node --test, which these suites were written for, has no per-test timeout;
// Bun's default is 5 s, which cuts off suites that start Nest, PGlite or
// `prisma migrate diff`. bunfig.toml has no timeout setting, so set it here.
import { setDefaultTimeout } from 'bun:test';

setDefaultTimeout(600_000);
