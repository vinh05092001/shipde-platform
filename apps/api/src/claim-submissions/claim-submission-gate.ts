import type { ClaimEvidenceCompleteness } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** The approved policy version that allowed a submission (D15), recorded in its audit row. */
export type GatePolicy = { policy_id: string; policy_version: number };

/**
 * D14: a manual submission needs the FEAT-CLM-02 verdict COMPLETE. UNKNOWN (no single approved,
 * readable policy for the claim's carrier, type and day) and INCOMPLETE (a required code with no
 * visible source) are refused with closed codes only: the reason, or the missing codes in order.
 */
export function submissionGate(completeness: ClaimEvidenceCompleteness): GatePolicy {
  const { verdict, reason, policy, missing } = completeness;
  if (verdict === 'UNKNOWN' || !policy)
    throw new CanonicalApiException(
      409,
      'CLAIM_POLICY_NOT_APPROVED',
      'Chưa có chính sách khiếu nại đã duyệt áp dụng cho hồ sơ này',
      false,
      undefined,
      [
        {
          field: 'policy',
          code: reason ?? 'NO_APPROVED_POLICY',
          message: 'Chưa có chính sách áp dụng',
        },
      ]
    );
  if (verdict !== 'COMPLETE')
    throw new CanonicalApiException(
      409,
      'CLAIM_EVIDENCE_INCOMPLETE',
      'Hồ sơ khiếu nại còn thiếu chứng cứ chính sách yêu cầu',
      false,
      undefined,
      missing.map((code) => ({ field: 'evidence', code, message: 'Thiếu chứng cứ bắt buộc' }))
    );
  return { policy_id: policy.id, policy_version: policy.version };
}
