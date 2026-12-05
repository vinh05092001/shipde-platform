import { PickupHandoverPage } from '@/features/pickup-handover/PickupHandoverPage';

/** SCR-PICK-01 handover on its own route until the pickup screen exists (FEAT-PUP-02 D8). */
export default async function PickupHandoverRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PickupHandoverPage requestId={id} />;
}
