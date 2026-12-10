import { PermissionGate } from '@/components/shell/PermissionGate';
import { BankStatementsPanel } from '@/features/bank-statements/BankStatementsPanel';

export default function BankStatementsPage() {
  return (
    <PermissionGate title="Sao kê ngân hàng" permission="reconciliation:import_settlement_bank">
      <BankStatementsPanel />
    </PermissionGate>
  );
}
