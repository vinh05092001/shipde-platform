import { RateTestExamplesPanel } from '@/features/rate-test-examples/RateTestExamplesPanel';

export default async function RateVersionExamplesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <RateTestExamplesPanel versionId={id} />;
}
