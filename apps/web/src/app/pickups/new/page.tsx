import { PickupCreatePage } from '@/features/pickup-requests/PickupCreatePage';

/** SCR-PICK-01 create (FEAT-PUP-01 Slice B2, D16): `?ids=<uuid>,<uuid>,...`, at most 100. */
export default async function PickupCreateRoute({
  searchParams,
}: {
  searchParams: Promise<{ ids?: string | string[] }>;
}) {
  const { ids } = await searchParams;
  return <PickupCreatePage rawIds={Array.isArray(ids) ? ids.join(',') : (ids ?? '')} />;
}
