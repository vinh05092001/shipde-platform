import { PermissionGate } from '@/components/shell/PermissionGate';
import { OnboardingScreen } from '@/components/OnboardingScreen';

export default function OnboardingPage() {
  return (
    <PermissionGate title="Thiết lập ban đầu" permission={['iam:shop_view', 'iam:shop_config']}>
      <OnboardingScreen />
    </PermissionGate>
  );
}
