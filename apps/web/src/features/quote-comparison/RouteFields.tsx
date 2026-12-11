import { useState } from 'react';
import { AddressNormalizeField } from '@/features/addresses/AddressNormalizeField';
import type { WarehouseOption } from '@/features/orders/source-order/api';
import { Button } from '@/components/ui/button';
import type { RouteDraft } from './route-model';

const labels = {
  weightGram: 'Khối lượng (g)',
  codVnd: 'Thu hộ COD (đ)',
  declaredValueVnd: 'Giá trị khai báo (đ)',
  lengthCm: 'Dài (cm)',
  widthCm: 'Rộng (cm)',
  heightCm: 'Cao (cm)',
};
export function RouteFields({
  draft,
  warehouses,
  update,
  invalid,
  busy,
  stale,
}: {
  draft: RouteDraft;
  warehouses: WarehouseOption[];
  update: (changes: Partial<RouteDraft>) => void;
  invalid: readonly string[];
  busy: boolean;
  stale: boolean;
}) {
  const [parcel, setParcel] = useState(false);
  const [wardName, setWardName] = useState<{ code: string; name: string } | null>(null);
  const field = (key: keyof typeof labels) => (
    <label key={key} className="grid gap-1 text-sm font-medium" htmlFor={key}>
      {labels[key]}
      <input
        id={key}
        className="modern-input min-h-11 w-full tabular-nums"
        inputMode="numeric"
        value={draft[key]}
        aria-invalid={invalid.includes(key)}
        aria-describedby={invalid.includes(key) ? 'route-error' : undefined}
        onChange={(e) => update({ [key]: e.target.value })}
      />
    </label>
  );
  const parcelOpen =
    parcel ||
    invalid.some((f) => ['declaredValueVnd', 'lengthCm', 'widthCm', 'heightCm'].includes(f));
  return (
    <div className="space-y-4">
      <div className="grid items-end gap-4 md:grid-cols-2 xl:grid-cols-6">
        <label className="grid gap-1 text-sm font-medium">
          Kho gửi
          <select
            id="warehouse_id"
            className="modern-input min-h-11 w-full"
            value={draft.warehouse_id}
            aria-invalid={invalid.includes('warehouse_id')}
            onChange={(e) =>
              update({
                warehouse_id: e.target.value,
                originProvince: '',
                originDistrict: '',
                originWard: '',
              })
            }
          >
            <option value="">Chọn kho gửi</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
        <div className="min-w-0 xl:col-span-2 [&_input]:min-h-11 [&_button]:min-h-11">
          {draft.destWard ? (
            <div>
              <span className="text-sm font-medium">Phường/xã nhận</span>
              <Button
                type="button"
                variant="outline"
                className="mt-1 min-h-11 w-full"
                onClick={() =>
                  update({
                    destProvince: '',
                    destDistrict: '',
                    destWard: '',
                    reference_version: '',
                  })
                }
              >
                {wardName?.code === draft.destWard
                  ? wardName.name
                  : `Mã phường/xã ${draft.destWard} · Tỉnh ${draft.destProvince}`}{' '}
                · Sửa
              </Button>
            </div>
          ) : (
            <AddressNormalizeField
              legend="Phường/xã nhận"
              requiredFields={['ward']}
              onResolutionChange={(res) => {
                if (res.status !== 'CONFIRMED' || !res.candidate.ward) return;
                const { province, district, ward } = res.candidate;
                setWardName({ code: ward.code, name: ward.name + ', ' + province.name });
                update({
                  destProvince: province.code,
                  destDistrict: district?.code ?? '',
                  destWard: ward.code,
                  reference_version: res.reference_version,
                });
              }}
            />
          )}
        </div>
        {field('weightGram')}
        {field('codVnd')}
        <Button type="submit" className="min-h-11" disabled={busy}>
          {busy ? 'Đang tra cứu…' : stale ? 'So sánh lại' : 'So sánh'}
        </Button>
      </div>
      <Button
        type="button"
        variant="ghost"
        className="min-h-11"
        aria-expanded={parcelOpen}
        onClick={() => setParcel(!parcelOpen)}
      >
        Sửa kiện hàng
      </Button>
      {parcelOpen && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {field('declaredValueVnd')}
          {field('lengthCm')}
          {field('widthCm')}
          {field('heightCm')}
        </div>
      )}
    </div>
  );
}
