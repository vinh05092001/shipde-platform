import { ExceptionAssignmentScreen } from '@/features/exception-assignment/ExceptionAssignmentScreen';

export default async function ExceptionAssignmentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ExceptionAssignmentScreen caseId={id} />;
}
