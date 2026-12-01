import tsParser from '@typescript-eslint/parser';
import tseslint from 'typescript-eslint';

// Shared lint floor for TypeScript packages and apps.
// The two promise rules need type information, so the parser runs the
// TypeScript project service against each package's own tsconfig.
const TEST_FILES = ['**/*.spec.ts', '**/*.test.ts', '**/test-support/**'];

export const baseEslintConfig = [
  {
    // Existing violations are silenced line by line with a reason. A disable
    // comment that no longer matches a violation fails the lint.
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    ignores: [
      'dist/**',
      'build/**',
      'out/**',
      '.next/**',
      'node_modules/**',
      '*.tsbuildinfo',
      'coverage/**',
    ],
  },
  {
    // Test files sit outside each package's tsconfig, so they are parsed
    // without type information and only the source rules below need types.
    files: TEST_FILES,
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    },
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    ignores: TEST_FILES,
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        projectService: true,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
    },
    rules: {
      // An unawaited promise in a request handler or job loses its error and
      // can let a write finish after the response says it failed.
      '@typescript-eslint/no-floating-promises': 'error',
      // A promise passed where a boolean or void callback is expected is
      // always truthy or silently dropped.
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
];

export default baseEslintConfig;
