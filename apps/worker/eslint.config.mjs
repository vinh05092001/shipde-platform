import baseConfig from '@shipde/config/eslint.base.mjs';

export default [
  ...baseConfig,
  {
    // Known debt recorded in docs/ai-factory/performance-baseline.json:
    // async callbacks passed to setInterval and worker.on.
    files: ['src/dispatcher/outbox.dispatcher.ts', 'src/queue/smoke.worker.ts'],
    rules: { '@typescript-eslint/no-misused-promises': 'warn' },
  },
];
