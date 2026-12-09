'use client';

import React from 'react';
import type { LimitKey } from './shop-entitlements';

/** The visible reason next to a create button disabled by a reached shop limit (FEAT-ADM-06). */
export function LimitNotice({ limitKey, message }: { limitKey: LimitKey; message: string | null }) {
  if (!message) return null;
  return (
    <p
      id={`shop-limit-${limitKey}`}
      data-testid="shop-limit-message"
      className="text-xs font-medium text-(--status-warn-text)"
    >
      {message}
    </p>
  );
}
