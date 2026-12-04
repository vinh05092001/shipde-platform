import type { ShipmentLabel } from '@shipde/contracts';
import { CARRIER_LABEL, formatTime } from '../tracking/labels';
import { code128Bars } from './code128';

/** Integer VND (or grams) with dot grouping; the A1 decoder admits only safe integers. */
export const groupDigits = (value: number) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
export const codText = (amount: number) =>
  amount === 0 ? 'Không thu hộ' : `${groupDigits(amount)} ₫`;

const place = (parts: (string | null)[]) => parts.filter((part) => part && part.trim()).join(', ');

/** The tracking code as Code 128 B bars (D3, D9.5); the decoder guarantees set B can encode it. */
export function Barcode({ value }: { value: string }) {
  const symbol = code128Bars(value);
  if (!symbol) return null;
  return (
    <svg
      data-testid="label-barcode"
      role="img"
      aria-label={`Mã vạch Code 128 của ${value}`}
      viewBox={`0 0 ${symbol.width} 40`}
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
      className="h-20 w-full bg-white"
    >
      {symbol.bars.map((bar) => (
        <rect key={bar.x} x={bar.x} y={0} width={bar.width} height={40} fill="#000" />
      ))}
    </svg>
  );
}

function Party({
  title,
  testId,
  name,
  phone,
  address,
  note,
}: {
  title: string;
  testId: string;
  name: string;
  phone: string;
  address: string;
  note?: string;
}) {
  return (
    <section data-testid={testId} className="space-y-0.5 border-t border-black pt-2">
      <h2 className="text-xs font-semibold uppercase">{title}</h2>
      <p className="font-semibold">{name}</p>
      <p className="tabular-nums">
        {phone}
        {note && <span className="ml-1 text-xs">({note})</span>}
      </p>
      <p>{address}</p>
    </section>
  );
}

/**
 * The approved normalized label (D2) drawn from A1's structured data. Black on white with no
 * colour, so it prints the same on a thermal printer; the print stylesheet prints only this sheet.
 */
export function LabelSheet({ label }: { label: ShipmentLabel }) {
  const { sender, recipient } = label;
  return (
    <article
      data-testid="label-sheet"
      data-print-label=""
      aria-label={`Nhãn vận đơn ${label.tracking_code}`}
      className="mx-auto w-full max-w-md space-y-2 border border-black bg-white p-3 text-sm text-black"
    >
      <header className="flex items-baseline justify-between gap-2">
        <p data-testid="label-carrier" className="text-lg font-bold">
          {CARRIER_LABEL[label.carrier_code]}
        </p>
        <p className="text-xs">Nhãn Ship Dễ (chuẩn hoá)</p>
      </header>
      <Barcode value={label.barcode.value} />
      <p data-testid="label-code" className="text-center font-mono text-lg font-bold break-all">
        {label.tracking_code}
      </p>
      <Party
        title="Người gửi"
        testId="label-sender"
        name={`${sender.name} · ${sender.contact_name}`}
        phone={sender.phone}
        address={place([sender.address_line, sender.ward, sender.district, sender.province])}
      />
      <Party
        title="Người nhận"
        testId="label-recipient"
        name={recipient.name}
        phone={recipient.phone}
        note={recipient.phone_masked ? 'số đã ẩn' : undefined}
        address={place([
          recipient.address_line,
          recipient.ward,
          recipient.district,
          recipient.province,
        ])}
      />
      <dl className="grid grid-cols-2 gap-2 border-t border-black pt-2">
        <div>
          <dt className="text-xs">Thu hộ (COD)</dt>
          <dd data-testid="label-cod" className="text-lg font-bold tabular-nums">
            {codText(label.cod_amount)}
          </dd>
        </div>
        <div>
          <dt className="text-xs">Khối lượng khai báo</dt>
          <dd data-testid="label-weight" className="font-semibold tabular-nums">
            {groupDigits(label.declared_weight_g)} g
          </dd>
        </div>
        <div>
          <dt className="text-xs">Mã đơn hàng</dt>
          <dd data-testid="label-order" className="font-mono break-all">
            {label.order_code}
          </dd>
        </div>
        <div>
          <dt className="text-xs">Tạo vận đơn (giờ Việt Nam)</dt>
          <dd data-testid="label-created" className="tabular-nums">
            {formatTime(label.shipment_created_at)}
          </dd>
        </div>
      </dl>
    </article>
  );
}
