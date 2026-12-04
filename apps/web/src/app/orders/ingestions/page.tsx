import { OrderIngestionPage } from '@/features/order-ingestion/OrderIngestionPage';

/** Order ingestion: send an OMS/POS batch and review each row (FEAT-SRC-02 Slice B, D20). */
export default function OrderIngestionRoute() {
  return <OrderIngestionPage />;
}
