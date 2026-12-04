import { BulkLabelPrintScreen } from '@/features/labels/BulkLabelPrintScreen';

/** SCR-LABEL-01 bulk print (FEAT-LBL-02 Slice B, D7.1): `?ids=<uuid>,<uuid>,...`, at most 50. */
export default async function BulkLabelPrintRoute({
  searchParams,
}: {
  searchParams: Promise<{ ids?: string | string[] }>;
}) {
  const { ids } = await searchParams;
  return <BulkLabelPrintScreen rawIds={Array.isArray(ids) ? ids.join(',') : (ids ?? '')} />;
}
