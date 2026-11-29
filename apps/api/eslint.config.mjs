import baseConfig from '@shipde/config/eslint.base.mjs';

// Controllers call services; only services and repositories talk to Prisma
// (docs/product-spec/docs/06-architecture/BACKEND-ARCHITECTURE.md, "Layers").
const CONTROLLER_PRISMA_BAN = {
  paths: [{ name: '@prisma/client', message: 'Controllers must not use Prisma; call a service.' }],
  patterns: [
    {
      group: ['**/prisma/prisma.service', '**/prisma/prisma.service.*'],
      message: 'Controllers must not inject PrismaService; call a service.',
    },
  ],
};

export default [
  ...baseConfig,
  {
    files: ['src/**/*.controller.ts'],
    rules: { 'no-restricted-imports': ['error', CONTROLLER_PRISMA_BAN] },
  },
  {
    // Known debt recorded in docs/ai-factory/performance-baseline.json:
    // this controller already reads roles through PrismaService.
    files: ['src/shops/shops.controller.ts'],
    rules: { 'no-restricted-imports': ['warn', CONTROLLER_PRISMA_BAN] },
  },
];
