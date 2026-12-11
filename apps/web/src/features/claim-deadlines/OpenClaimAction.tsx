'use client';

import { useContext, useEffect, useRef, useState, type FormEvent } from 'react';
import type { ShipmentTracking } from '@shipde/contracts';
import { ClipboardPlus } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { ShellPermissions } from '@/components/shell/AppShell';
import { Sheet } from '@/components/ui/sheet';
import {
  ownerChangeIn,
  ownerEpoch,
  screenOwner,
  sessionRequest,
  stillOwns,
  type SessionOwner,
} from '@/features/claim-policies/session-request';
import { ShopEntitlementsContext } from '@/features/shop-entitlements/shop-entitlements';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import { beginTrackingSession, type TrackingSession } from '../tracking/session-end';
import {
  decodeIntake,
  decodeIntakeFindings,
  eligibleFindings,
  initialClaimCategory,
  intakeBody,
  intakeFailure,
  needsFinding,
  referenceOf,
  UNCERTAIN,
  type Intake,
} from './claim-intake-api';
import { ClaimIntakeForm, type ClaimIntakeError, type FindingAnswer } from './ClaimIntakeForm';

type Props = {
  token: string;
  shipmentId: string;
  carrierCode: ShipmentTracking['carrier_code'];
  trackingStatus: ShipmentTracking['current_status'];
  onSessionInvalid: (correlationId: string | null, session: TrackingSession) => boolean;
  disabled?: boolean;
};
type Attempt = { key: string; body: Intake };
type Owner = { value: SessionOwner; epoch: number };
const REPLACED = 'Phiên đăng nhập đã thay đổi. Hãy tải lại trang trước khi tiếp tục.';

export function OpenClaimAction(props: Props) {
  const permissions = useContext(ShellPermissions);
  const grants = useContext(ShopEntitlementsContext);
  const { merchant } = useAuth();
  if (
    !permissions?.includes('claim:verify_submit') ||
    grants.capabilities?.CLAIMS !== true ||
    !merchant?.id
  )
    return null;
  return (
    <ClaimSheet
      key={merchant.id + ':' + props.shipmentId}
      {...props}
      shopId={merchant.id}
      canReadFindings={permissions.includes('reconciliation:run_review_audit')}
    />
  );
}

function ClaimSheet({
  token,
  shipmentId,
  carrierCode,
  trackingStatus,
  onSessionInvalid,
  disabled,
  shopId,
  canReadFindings,
}: Props & { shopId: string; canReadFindings: boolean }) {
  const [open, setOpen] = useState(false);
  const [owner, setOwner] = useState<Owner | null>(null);
  const [chosenCategory, setCategory] = useState<Intake['claim_type'] | null>(null);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [finding, setFinding] = useState('');
  const [retryRead, setRetryRead] = useState(0);
  const [findings, setFindings] = useState<FindingAnswer | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [error, setError] = useState<ClaimIntakeError | null>(null);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const write = useRef<AbortController | null>(null);
  const category =
    attempt?.body.claim_type ?? chosenCategory ?? initialClaimCategory(trackingStatus);
  useEffect(() => () => write.current?.abort(), []);
  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (!owner || !ownerChangeIn(event)) return;
      write.current?.abort();
      write.current = null;
      setBusy(false);
      setOpen(false);
      setOwner(null);
      setCategory(null);
      setAmount('');
      setNote('');
      setFinding('');
      setFindings(null);
      setAttempt(null);
      setError({ message: REPLACED, reference: null });
      setBlocked(true);
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [owner]);

  const financial = needsFinding(category) && canReadFindings;
  useEffect(() => {
    if (!open || !financial || !owner || !stillOwns(owner.value, owner.epoch)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    const session = beginTrackingSession(token);
    const current = () => !controller.signal.aborted && stillOwns(owner.value, owner.epoch);
    async function load() {
      try {
        const result = await sessionRequest(
          owner?.value ?? null,
          '/api/v1/shipments/' + encodeURIComponent(shipmentId) + '/findings',
          { signal }
        );
        if (!current() || result.outcome === 'replaced') return;
        if (result.outcome === 'expired') {
          onSessionInvalid(referenceOf(result), session);
          return;
        }
        const data = result.status === 200 ? decodeIntakeFindings(result.body, shipmentId) : null;
        setFindings({
          attempt: retryRead,
          data,
          ...(!data && {
            error: {
              message:
                result.status === 403
                  ? 'Bạn chưa có quyền xem sai lệch của vận đơn.'
                  : 'Chưa tải được sai lệch của vận đơn.',
              reference: referenceOf(result),
            },
          }),
        });
      } catch {
        if (current())
          setFindings({
            attempt: retryRead,
            data: null,
            error: { message: 'Chưa tải được sai lệch của vận đơn.', reference: null },
          });
      }
    }
    void load();
    return () => controller.abort();
  }, [open, financial, owner, shipmentId, token, retryRead, onSessionInvalid]);

  const answer = findings?.attempt === retryRead ? findings : null;
  const choices = eligibleFindings(answer?.data?.findings.findings ?? [], category);

  function changeOpen(next: boolean) {
    if (write.current) return;
    if (!next) {
      setOpen(false);
      return;
    }
    const value = screenOwner(token);
    if (!value || value.merchantId !== shopId || (owner && !stillOwns(owner.value, owner.epoch))) {
      setError({ message: REPLACED, reference: null });
      setBlocked(true);
      setOpen(true);
      return;
    }
    if (!owner) setOwner({ value, epoch: ownerEpoch() });
    setOpen(true);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (write.current || blocked) return;
    if (!owner || !stillOwns(owner.value, owner.epoch)) {
      setBlocked(true);
      setError({ message: REPLACED, reference: null });
      return;
    }
    const built = attempt
      ? { body: attempt.body }
      : intakeBody(shipmentId, category, amount, note, finding, choices);
    if ('message' in built) {
      setError({ message: built.message, reference: null });
      return;
    }
    const command = attempt ?? { body: built.body, key: clientRequestId() };
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    const session = beginTrackingSession(token);
    write.current = controller;
    setAttempt(command);
    setBusy(true);
    setError(null);
    try {
      const result = await sessionRequest(owner.value, '/api/v1/claims', {
        method: 'POST',
        body: JSON.stringify(command.body),
        headers: { 'Idempotency-Key': command.key },
        signal,
      });
      if (controller.signal.aborted) return;
      if (result.outcome === 'replaced' || !stillOwns(owner.value, owner.epoch)) {
        setBlocked(true);
        setError({ message: REPLACED, reference: null });
        return;
      }
      if (result.outcome === 'expired') {
        setBlocked(true);
        onSessionInvalid(referenceOf(result), session);
        return;
      }
      const claimId =
        result.status === 201 ? decodeIntake(result.body, command.body, carrierCode) : null;
      if (claimId) {
        setBlocked(true);
        window.location.assign('/claims/cases/' + encodeURIComponent(claimId));
        return;
      }
      const failed = intakeFailure(result);
      setError(failed);
      if (!failed.freeze) setAttempt(null);
      if (failed.blocked) setBlocked(true);
    } catch {
      if (!controller.signal.aborted) setError({ message: UNCERTAIN, reference: null });
    } finally {
      if (!controller.signal.aborted) {
        write.current = null;
        setBusy(false);
      }
    }
  }

  const frozen = !!attempt;
  return (
    <>
      <button
        type="button"
        className="btn-primary"
        disabled={disabled}
        onClick={() => changeOpen(true)}
      >
        <ClipboardPlus size={16} aria-hidden="true" /> Mở hồ sơ khiếu nại
      </button>
      <Sheet open={open} onOpenChange={changeOpen} title="Mở hồ sơ khiếu nại">
        <ClaimIntakeForm
          category={category}
          setCategory={(value) => {
            setCategory(value);
            setFinding('');
            setError(null);
          }}
          amount={amount}
          setAmount={(value) => {
            setAmount(value);
            setError(null);
          }}
          note={note}
          setNote={(value) => {
            setNote(value);
            setError(null);
          }}
          finding={finding}
          setFinding={(value) => {
            setFinding(value);
            setError(null);
          }}
          choices={choices}
          answer={answer}
          error={error}
          canReadFindings={canReadFindings}
          busy={busy}
          blocked={blocked}
          frozen={frozen}
          retryRead={() => setRetryRead((n) => n + 1)}
          submit={submit}
        />
      </Sheet>
    </>
  );
}
