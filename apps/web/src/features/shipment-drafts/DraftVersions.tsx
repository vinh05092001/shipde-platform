'use client';

import React, { useEffect, useState } from 'react';
import { DraftError, fetchVersions, type VersionPage } from './draft-api';
import { PAYER_LABEL } from './draft-form';

const PAGE_SIZE = 20;
const vnd = new Intl.NumberFormat('vi-VN');
const when = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

type Load = { key: string; page?: VersionPage; error?: DraftError };

/** Saved versions of the draft, newest first (listShipmentDraftVersions), re-read after each save. */
export function DraftVersions({
  id,
  token,
  revision,
  onExpired,
}: {
  id: string;
  token: string;
  revision: number;
  onExpired: () => void;
}) {
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load | null>(null);
  const key = `${revision}|${page}|${attempt}`;

  useEffect(() => {
    const controller = new AbortController();
    const onStatus = (status: number) => {
      if (status === 401) onExpired();
    };
    fetchVersions(token, id, page, PAGE_SIZE, controller.signal, onStatus).then(
      (result) => {
        if (!controller.signal.aborted) setLoad({ key, page: result });
      },
      (caught: unknown) => {
        if (controller.signal.aborted) return;
        setLoad({
          key,
          error: caught instanceof DraftError ? caught : new DraftError('unavailable', null),
        });
      }
    );
    return () => controller.abort();
    // onExpired is read at answer time only; a new callback identity must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, token, id]);

  const current = load?.key === key ? load : null;
  const pages = current?.page ? Math.max(1, Math.ceil(current.page.total / PAGE_SIZE)) : 1;
  return (
    <section aria-labelledby="draft-versions" className="space-y-2" data-testid="draft-versions">
      <h3 id="draft-versions" className="text-sm font-semibold">
        Các phiên bản đã lưu
      </h3>
      {!current && (
        <p role="status" aria-busy="true" className="text-sm text-[var(--text-muted)]">
          Đang tải lịch sử phiên bản…
        </p>
      )}
      {current?.error && (
        <div role="alert" className="space-y-2 text-sm text-[var(--status-risk-text)]">
          <p>
            {current.error.kind === 'forbidden'
              ? 'Bạn không có quyền xem lịch sử phiên bản (403).'
              : 'Không tải được lịch sử phiên bản.'}
          </p>
          {current.error.kind !== 'forbidden' && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Tải lại lịch sử
            </button>
          )}
        </div>
      )}
      {current?.page && (
        <>
          <table className="modern-table w-full text-sm">
            <thead>
              <tr>
                <th scope="col">Phiên bản</th>
                <th scope="col">Lưu lúc</th>
                <th scope="col">Khối lượng</th>
                <th scope="col">COD</th>
                <th scope="col">Khai báo</th>
                <th scope="col">Người trả phí</th>
              </tr>
            </thead>
            <tbody>
              {current.page.versions.map((v) => (
                <tr key={v.version}>
                  <td className="tabular-nums">
                    {v.version}
                    {v.version === current.page?.currentVersion && ' (hiện tại)'}
                  </td>
                  <td className="tabular-nums">{when.format(new Date(v.created_at))}</td>
                  <td className="tabular-nums">{vnd.format(v.weight_gram)} g</td>
                  <td className="tabular-nums">{vnd.format(v.cod_vnd)} ₫</td>
                  <td className="tabular-nums">{vnd.format(v.declared_value_vnd)} ₫</td>
                  <td>{PAYER_LABEL[v.fee_payer]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pages > 1 && (
            <div className="flex items-center gap-2 text-sm">
              <button
                type="button"
                className="btn-secondary"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                Mới hơn
              </button>
              <span className="tabular-nums">
                Trang {page}/{pages}
              </span>
              <button
                type="button"
                className="btn-secondary"
                disabled={page >= pages}
                onClick={() => setPage((p) => p + 1)}
              >
                Cũ hơn
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
