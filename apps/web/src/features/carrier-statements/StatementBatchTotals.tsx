import React, { useId } from 'react';
import type { CarrierStatementImport } from '@shipde/contracts';
import { CONTROL_TEXT, vnd } from './labels';

const declared = (amount: number | null) => (amount === null ? 'Không khai' : vnd(amount));

export function StatementBatchTotals({ data }: { data: CarrierStatementImport }) {
  const batchesHeadingId = useId();
  return (
    <>
      <div className="hidden max-w-full overflow-x-auto md:block">
        <table data-testid="statement-batches-table" className="w-full border-collapse text-sm">
          <caption className="pb-2 text-left font-medium">Tổng kiểm soát theo lô</caption>
          <thead className="bg-(--bg-subtle)">
            <tr className="border-b border-(--border-subtle) text-left text-(--text-secondary)">
              <th scope="col" className="py-2 pr-3 font-medium">
                Lô
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Số dòng
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                COD cộng dòng
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                COD hãng khai
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Phí cộng dòng
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Phí hãng khai
              </th>
              <th scope="col" className="py-2 font-medium">
                Kiểm soát
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-(--border-subtle)">
            {data.batches.map((batch) => (
              <tr key={batch.batch_ref} data-testid="statement-batch">
                <th scope="row" className="py-2 pr-3 text-left font-mono font-normal">
                  {batch.batch_ref}
                </th>
                <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                  {batch.line_count}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                  {vnd(batch.cod_total_vnd)}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                  {declared(batch.declared_cod_total_vnd)}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                  {vnd(batch.fee_total_vnd)}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums whitespace-nowrap">
                  {declared(batch.declared_fee_total_vnd)}
                </td>
                <td className="py-2 whitespace-nowrap">
                  <span className={CONTROL_TEXT[batch.control_status].badge}>
                    {CONTROL_TEXT[batch.control_status].label}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="space-y-2 md:hidden" data-testid="statement-batches-mobile">
        <h3 id={batchesHeadingId} className="text-sm font-medium">
          Tổng kiểm soát theo lô
        </h3>
        <ul aria-labelledby={batchesHeadingId} className="divide-y divide-(--border-subtle)">
          {data.batches.map((batch) => (
            <li
              key={batch.batch_ref}
              data-testid="statement-batch-card"
              className="space-y-2.5 p-3 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="sr-only">Lô: </span>
                  <span className="break-all font-mono font-semibold text-(--text-primary)">
                    {batch.batch_ref}
                  </span>
                  <span className="ml-2 text-xs tabular-nums text-(--text-secondary)">
                    <span className="sr-only">Số dòng: </span>
                    {batch.line_count} dòng
                  </span>
                </div>
                <span className={CONTROL_TEXT[batch.control_status].badge}>
                  <span className="sr-only">Kiểm soát: </span>
                  {CONTROL_TEXT[batch.control_status].label}
                </span>
              </div>
              <dl className="space-y-1.5 border-t border-(--border-subtle) pt-2 text-xs tabular-nums">
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-(--text-secondary)">COD cộng dòng</dt>
                  <dd className="whitespace-nowrap font-medium text-(--text-primary)">
                    {vnd(batch.cod_total_vnd)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-(--text-secondary)">COD hãng khai</dt>
                  <dd className="whitespace-nowrap font-medium text-(--text-primary)">
                    {declared(batch.declared_cod_total_vnd)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-(--text-secondary)">Phí cộng dòng</dt>
                  <dd className="whitespace-nowrap font-medium text-(--text-primary)">
                    {vnd(batch.fee_total_vnd)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-(--text-secondary)">Phí hãng khai</dt>
                  <dd className="whitespace-nowrap font-medium text-(--text-primary)">
                    {declared(batch.declared_fee_total_vnd)}
                  </dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
