import nextConfig from 'eslint-config-next';

const eslintConfig = [
  ...nextConfig,
  {
    // The web app talks to the API over HTTP and shared packages only.
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@shipde/api', '@shipde/api/*', '**/apps/api/**', '**/api/src/**'],
              message: 'apps/web must not import API source; use @shipde/contracts or HTTP.',
            },
          ],
        },
      ],
    },
  },
  {
    ignores: [
      '.next/**',
      'out/**',
      'build/**',
      'dist/**',
      'node_modules/**',
      'next-env.d.ts',
      'coverage/**',
      'postcss.config.mjs',
    ],
  },
];

export default eslintConfig;
