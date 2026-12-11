import { formatSlaDays } from './normalized-quote';

export function QuoteDeliveryTime({
  days,
}: {
  days: { min_days: number; max_days: number } | null;
}) {
  return days === null ? (
    <span className="text-(--text-secondary)">Hãng chưa báo thời gian giao</span>
  ) : (
    <span>Giao trong {formatSlaDays(days.min_days, days.max_days)}</span>
  );
}
