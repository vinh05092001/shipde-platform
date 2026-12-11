import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ORIGIN } from './carrier-statement-validation-fixtures';

let bundleScript: string | null = null;
let tokenCss: string | null = null;

export async function ensureBundle(): Promise<{ bundleScript: string; tokenCss: string }> {
  if (bundleScript !== null && tokenCss !== null) {
    return { bundleScript, tokenCss };
  }
  const webRoot = resolve(process.cwd());
  const globalsRaw = readFileSync(resolve(webRoot, 'src/app/globals.css'), 'utf8');
  const css = globalsRaw.replace(/@import[^;]+;/g, '');
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(
    cacheDir,
    `carrier-statement-validation-entry-${process.pid}-${Date.now()}.tsx`
  );
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from '../../src/context/AuthContext';
import CarrierStatementsPage from '../../src/app/reconciliation/carrier-statements/page';
window.history.replaceState(null, '', '/reconciliation/carrier-statements');
createRoot(document.getElementById('root')!).render(
  <React.StrictMode><AuthProvider><CarrierStatementsPage /></AuthProvider></React.StrictMode>
);
`,
    'utf8'
  );
  try {
    bundleScript = execFileSync(
      'bun',
      [
        'build',
        entry,
        '--target=browser',
        '--format=iife',
        '--define',
        'process.env={}',
        '--define',
        'process.env.NODE_ENV="development"',
        '--define',
        `process.env.NEXT_PUBLIC_API_URL=${JSON.stringify(ORIGIN)}`,
      ],
      { cwd: webRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
  } finally {
    rmSync(entry, { force: true });
  }
  tokenCss = css;
  return { bundleScript: bundleScript!, tokenCss: tokenCss! };
}
