'use client';

import React from 'react';
import Link from 'next/link';
import { PowerOff } from 'lucide-react';
import type { ShopCapabilityId } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { CAPABILITY_LABEL } from './admin-labels';
import { useCapability } from './shop-entitlements';

/**
 * FEAT-ADM-06 D4/D9 (UI QA 10/12 N1): a capability the platform switched off for the shop is not a
 * missing role permission. The API refuses it with 403 `CAPABILITY_DISABLED` and the catalog id in
 * `error.capability`; every screen shows this one distinct state instead of its role-permission text.
 */
export const CAPABILITY_DISABLED = 'CAPABILITY_DISABLED';

/** Returned for a CAPABILITY_DISABLED refusal whose `capability` is missing or unknown. */
export const UNKNOWN_CAPABILITY = 'UNKNOWN' as const;
export type CapabilityOff = ShopCapabilityId | typeof UNKNOWN_CAPABILITY;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The switched-off capability named by a canonical error body, or null when the body is anything
 * else (a role or scope 403 stays a role or scope refusal).
 */
export function capabilityOffOf(body: unknown): CapabilityOff | null {
  if (!isRecord(body) || !isRecord(body.error)) return null;
  if (body.error.code !== CAPABILITY_DISABLED) return null;
  const id = body.error.capability;
  return typeof id === 'string' && Object.hasOwn(CAPABILITY_LABEL, id)
    ? (id as ShopCapabilityId)
    : UNKNOWN_CAPABILITY;
}

export function capabilityOffMessage(capability: CapabilityOff | null | undefined): string {
  const label =
    capability && capability !== UNKNOWN_CAPABILITY ? CAPABILITY_LABEL[capability] : null;
  return label
    ? `Ship Dễ đã tắt tính năng “${label}” cho cửa hàng. Liên hệ Ship Dễ nếu cần mở lại.`
    : 'Ship Dễ đã tắt tính năng này cho cửa hàng. Liên hệ Ship Dễ nếu cần mở lại.';
}

/** The distinct "switched off by Ship Dễ" state; not a forbidden or error panel. */
export function CapabilityOffPanel({
  capability,
  correlationId,
  links,
}: {
  capability: CapabilityOff | null | undefined;
  correlationId?: string | null;
  links?: { href: string; label: string }[];
}) {
  return (
    <section
      role="status"
      data-testid="state-capability-off"
      className="modern-card space-y-3 border-(--status-info-border) bg-(--status-info-bg) p-6"
    >
      <div className="flex items-start gap-3">
        <PowerOff
          aria-hidden="true"
          className="mt-0.5 h-5 w-5 shrink-0 text-(--status-info-text)"
        />
        <div className="space-y-1">
          <h2 className="font-semibold text-(--text-primary)">Tính năng đang tắt</h2>
          <p className="text-sm text-(--text-secondary)">{capabilityOffMessage(capability)}</p>
        </div>
      </div>
      {correlationId !== undefined && <CorrelationId value={correlationId} />}
      {links && links.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {links.map((link) => (
            <Link key={link.href} href={link.href} className="btn-secondary inline-flex">
              {link.label}
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * Shows the switched-off state instead of a screen whose whole purpose is the capability, when the
 * shell's `/me` says it is explicitly off. Unknown capabilities mount the screen; the API decides.
 */
export function CapabilityGate({
  capability,
  title,
  children,
}: {
  capability: ShopCapabilityId;
  title: string;
  children: React.ReactNode;
}) {
  if (useCapability(capability)) return <>{children}</>;
  return (
    <main className="mx-auto max-w-3xl space-y-4 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-bold">{title}</h1>
      <CapabilityOffPanel capability={capability} links={[{ href: '/', label: 'Về trang đầu' }]} />
    </main>
  );
}
