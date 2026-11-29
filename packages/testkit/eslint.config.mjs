import baseConfig from '@shipde/config/eslint.base.mjs';

export default [
  ...baseConfig,
  {
    // Known debt recorded in docs/ai-factory/performance-baseline.json:
    // async request handlers in the mock carrier server.
    files: ['src/carriers/server.ts'],
    rules: { '@typescript-eslint/no-misused-promises': 'warn' },
  },
];
