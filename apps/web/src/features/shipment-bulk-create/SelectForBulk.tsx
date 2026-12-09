'use client';

import Link from 'next/link';
import React, { useState } from 'react';
import type { ShipmentDraft } from '../shipment-drafts/draft-api';
import { MAX_ROWS, readBatch, readSelection, writeSelection } from './bulk-store';
import { useCapability } from '../shop-entitlements/shop-entitlements';

/**
 * D15: on SCR-SHIP-01 a DRAFT draft is added to (or removed from) this tab's bulk selection at the
 * saved version on screen (`ready`: nothing unsaved). The selection is locked while a sent batch is kept (D17).
 */
export function SelectForBulk(props: { token: string; draft: ShipmentDraft; ready: boolean }) {
  const { token, draft, ready } = props;
  const [selection, setSelection] = useState(() => readSelection(token));
  const [locked] = useState(() => readBatch(token) !== null);
  const bulkOn = useCapability('BULK_IMPORT');
  const id = draft.id.toLowerCase();
  const mine = selection.find((s) => s.draft_id.toLowerCase() === id);
  const others = selection.filter((s) => s.draft_id.toLowerCase() !== id);
  const current = mine?.version === draft.version;
  const full = !mine && selection.length >= MAX_ROWS;

  const toggle = () => {
    const next = current ? others : [...others, { draft_id: draft.id, version: draft.version }];
    if (writeSelection(token, next)) setSelection(next);
  };

  // FEAT-ADM-06: with BULK_IMPORT off the shop sends drafts one by one.
  if (!bulkOn || (draft.status !== 'DRAFT' && !mine)) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="bulk-select">
      {draft.status === 'DRAFT' && !locked && (
        <button type="button" className="btn-secondary" onClick={toggle} disabled={full || !ready}>
          {current
            ? 'Bỏ chọn khỏi lô gửi hàng loạt'
            : mine
              ? `Chọn lại ở phiên bản ${draft.version}`
              : 'Chọn để gửi hàng loạt'}
        </button>
      )}
      {locked && <span>Đang có lô gửi hàng loạt chưa xong; chưa đổi được lựa chọn.</span>}
      {full && <span>Lô đã đủ {MAX_ROWS} bản nháp.</span>}
      <Link className="underline" href="/shipment-drafts/bulk-create">
        Lô gửi hàng loạt ({selection.length})
      </Link>
    </div>
  );
}
