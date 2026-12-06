'use client';

import type { ComponentProps } from 'react';
import { ScopedEvidenceUpload } from '../return-evidence/ScopedEvidenceUpload';

type Props = Omit<ComponentProps<typeof ScopedEvidenceUpload>, 'entityId' | 'entityType'> & {
  claimId: string;
};

export function ClaimAttachmentUpload({ claimId, ...props }: Props) {
  return <ScopedEvidenceUpload {...props} entityType="CLAIM" entityId={claimId} />;
}
