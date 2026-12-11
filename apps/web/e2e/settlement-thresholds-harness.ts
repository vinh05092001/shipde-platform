import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from '@playwright/test';
import { registerLedgerHarness } from './cod-ledger-harness';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/reconciliation/settlement-thresholds/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = (at = '/reconciliation/settlement-thresholds') => {
  window.history.replaceState({}, '', at);
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page))
    )
  );
};`;

let css: string;
export function registerThresholdHarness() {
  registerLedgerHarness(APP);
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const from = resolve('src/app/globals.css');
    const tailwind = require('@tailwindcss/postcss');
    const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
    css = (await postcss([tailwind()]).process(await readFile(from, 'utf8'), { from })).css;
  });
}

export const thresholdsCss = () => css;

export const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
export const DRAFT_ID = '22222222-2222-4222-8222-222222222222';
export const AUTHOR_ID = '33333333-3333-4333-8333-333333333333';
export const APPROVER_ID = '44444444-4444-4444-8444-444444444444';
export const API_MATCH = /\/api\/v1\/policies\/settlement-thresholds/;
