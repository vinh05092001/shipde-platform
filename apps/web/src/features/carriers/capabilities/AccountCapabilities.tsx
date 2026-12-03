import React from 'react';
import type { CarrierAccountCapabilities } from '@shipde/contracts';
import {
  ENVIRONMENT_LABEL,
  capabilityLabel,
  levelLabel,
  observedLabel,
  sourceLabel,
  supportLabel,
  verificationLabel,
  type Tone,
} from './labels';

const TONE: Record<Tone, string> = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
  info: 'border-(--status-info-border) bg-(--status-info-bg) text-(--status-info-text)',
};

function Chip({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded border px-2 py-0.5 ${TONE[tone]}`}>
      {children}
    </span>
  );
}

export function AccountCapabilities({ account }: { account: CarrierAccountCapabilities }) {
  const headingId = `capabilities-${account.carrier_account_id}`;
  const verified = account.capabilities.filter((c) => c.verified_for_account).length;
  return (
    <section aria-labelledby={headingId} data-testid={headingId}>
      <h2 id={headingId} className="text-sm font-semibold text-(--text-primary) break-words">
        {account.carrier_code} · {account.alias}
      </h2>
      <p className="text-sm text-(--text-secondary)">
        Môi trường: {ENVIRONMENT_LABEL[account.environment]} ·{' '}
        <span className="tabular-nums">
          {verified}/{account.capabilities.length}
        </span>{' '}
        năng lực đã xác minh cho tài khoản
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="text-(--text-muted) border-b border-(--border-subtle)">
            <tr>
              <th scope="col" className="py-2 pr-3 font-medium">
                Năng lực
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                Hỗ trợ
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                Mức bằng chứng
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                Nguồn
              </th>
              <th scope="col" className="py-2 pr-3 font-medium">
                Ghi nhận lúc
              </th>
              <th scope="col" className="py-2 font-medium">
                Xác minh
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-(--border-subtle) text-(--text-secondary)">
            {account.capabilities.map((c) => {
              const support = supportLabel(c.support);
              const verification = verificationLabel(c);
              return (
                <tr key={c.capability}>
                  <th scope="row" className="py-2 pr-3 font-medium text-(--text-primary)">
                    {capabilityLabel(c.capability)}
                  </th>
                  <td className="py-2 pr-3">
                    <Chip tone={support.tone}>{support.text}</Chip>
                  </td>
                  <td className="py-2 pr-3">{levelLabel(c.evidence_level)}</td>
                  <td className="py-2 pr-3">
                    {sourceLabel(c.source)}
                    {c.source_ref && (
                      <span className="block font-mono text-xs break-all text-(--text-muted)">
                        {c.source_ref}
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-3 tabular-nums">{observedLabel(c.observed_at)}</td>
                  <td className="py-2">
                    <Chip tone={verification.tone}>{verification.text}</Chip>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
