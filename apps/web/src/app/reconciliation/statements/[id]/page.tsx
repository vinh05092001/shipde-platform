import { StatementEvidencePage } from '@/features/statement-evidence/StatementEvidencePage';

export default async function StatementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StatementEvidencePage statementId={id} />;
}
