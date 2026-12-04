import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EMPTY_FORM,
  checkSimulationForm,
  formFromSearch,
  queryParams,
  simulationSearch,
  type SimulationForm,
} from '@/features/rate-simulation/simulation-form';
import { stored } from './rate-versions-fixture';

// FEAT-RATE-05 Slice B1 (D14): the A1 D4/D5 rules run in the browser before any request.
const valid: SimulationForm = {
  ...EMPTY_FORM,
  id: stored.id,
  zone: 'INTRA_PROVINCE',
  weight: '3200',
  length: '10',
  width: '10',
  height: '10',
};

test('AC-RATE-05-12: a valid example becomes exactly the checked query', () => {
  const checked = checkSimulationForm({
    ...valid,
    id: ` ${stored.id.toUpperCase()} `,
    weight: ' 3200 ',
  });
  assert.deepEqual(checked, {
    ok: true,
    query: {
      id: stored.id,
      input: {
        zone: 'INTRA_PROVINCE',
        actual_weight_g: 3200,
        dimensions_cm: { length: 10, width: 10, height: 10 },
      },
    },
  });
  const noBox = checkSimulationForm({ ...valid, weight: '0', length: '', width: '', height: '' });
  assert.equal(noBox.ok && noBox.query.input.dimensions_cm, null);
  assert.equal(checkSimulationForm({ ...valid, weight: '1000000', length: '1000' }).ok, true);
});

test('AC-RATE-05-12: each invalid form names its field and builds no query', () => {
  const bad: [Partial<SimulationForm>, string][] = [
    [{ id: 'not-an-id' }, 'id'],
    [{ id: `${stored.id}/approve` }, 'id'],
    [{ zone: '' }, 'zone'],
    [{ zone: 'intra_province' }, 'zone'],
    [{ zone: 'INTER_PROVINCE' }, 'zone'],
    [{ weight: '3e2' }, 'weight'],
    [{ weight: '300.0' }, 'weight'],
    [{ weight: '+300' }, 'weight'],
    [{ weight: '-1' }, 'weight'],
    [{ weight: '0300' }, 'weight'],
    [{ weight: '' }, 'weight'],
    [{ weight: '1000001' }, 'weight'],
    [{ weight: '٣٠٠' }, 'weight'],
    [{ length: '0' }, 'length'],
    [{ width: '1001' }, 'width'],
    [{ height: '10.5' }, 'height'],
    [{ width: '' }, 'width'],
    [{ length: '', width: '' }, 'length'],
  ];
  for (const [over, field] of bad) {
    const checked = checkSimulationForm({ ...valid, ...over });
    assert.equal(checked.ok, false, JSON.stringify(over));
    assert.equal(!checked.ok && checked.field, field, JSON.stringify(over));
    assert.ok(!checked.ok && checked.message.length > 0);
  }
});

test('AC-RATE-05-12: the page link and the A1 query carry the same example', () => {
  const checked = checkSimulationForm(valid);
  assert.ok(checked.ok);
  assert.equal(
    simulationSearch(checked.query),
    'zone=INTRA_PROVINCE&actual_weight_g=3200&length_cm=10&width_cm=10&height_cm=10'
  );
  const link = queryParams(checked.query).toString();
  assert.equal(link.startsWith(`id=${stored.id}&`), true);
  assert.deepEqual(checkSimulationForm(formFromSearch(`?${link}`)), checked);
  const noBox = checkSimulationForm({ ...valid, length: '', width: '', height: '' });
  assert.ok(noBox.ok);
  assert.equal(simulationSearch(noBox.query), 'zone=INTRA_PROVINCE&actual_weight_g=3200');
  assert.deepEqual(formFromSearch(''), EMPTY_FORM);
});
