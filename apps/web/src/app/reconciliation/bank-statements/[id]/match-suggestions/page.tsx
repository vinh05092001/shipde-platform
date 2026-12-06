import { BankMatchSuggestionsPanel } from '@/features/bank-match-suggestions/BankMatchSuggestionsPanel';

export default async function BankStatementMatchSuggestionsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <BankMatchSuggestionsPanel importId={id} />;
}
