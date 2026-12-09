import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { getNavigation } from '@/components/shell/navigation';
import { overviewEntryRedirect } from '@/components/overview-entry';
import { legacyDestination } from '@/components/shell/legacy-destination';

test('FEAT-COM-01: the signed-in root opens /dashboard when the shell grants it', () => {
  const granted = getNavigation(['order:view']);
  assert.equal(overviewEntryRedirect(null, granted), '/dashboard');
  assert.equal(overviewEntryRedirect('', granted), '/dashboard');
  // Explicit legacy tabs (the Control Tower target included) and users without the
  // role dashboard stay where they are.
  assert.equal(overviewEntryRedirect('dashboard', granted), null);
  assert.equal(overviewEntryRedirect('shipments', granted), null);
  assert.equal(overviewEntryRedirect(null, []), null);
  assert.equal(overviewEntryRedirect(null, getNavigation(['shipment:receive_return'])), null);
});

test('FEAT-COM-01: the root page wires the redirect for signed-in users only', () => {
  const source = readFileSync(join(__dirname, '../app/page.tsx'), 'utf8');
  assert.match(source, /overviewEntryRedirect\(/);
  assert.match(source, /if \(isHydrating \|\| !isAuthenticated\) return;/);
  assert.match(source, /router\.replace\(overviewTarget\)/);
});

test('FEAT-COM-01: the prototype Control Tower is gone and its view opens /dashboard', () => {
  const source = readFileSync(join(__dirname, '../app/page.tsx'), 'utf8');
  assert.doesNotMatch(source, /ControlTowerTab|số liệu minh họa/);
  assert.equal(legacyDestination('dashboard', new URLSearchParams()), '/dashboard');
});
