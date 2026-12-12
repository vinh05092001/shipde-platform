'use client';

import { X } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DialogBody, DialogHeader } from '@/components/ui/dialog';
import { useDialogFocus } from '../catalog/useDialogFocus';
import { connectAccount, newIdempotencyKey, type Failure } from './api';
import { ConnectMethodFields, ConnectMethodFooter } from './ConnectMethodFields';
import {
  EMPTY_DRAFT,
  connectBody,
  validateDraft,
  type ConnectDraft,
  type ConnectCommand,
  type ConnectCarrier,
  type FieldErrors,
} from './form';
import { GhnLinkFeedback } from './GhnLinkFields';
import { useGhnLink } from './useGhnLink';
import { ConnectSubmissionFailure } from './ConnectSubmissionFailure';
import { CarrierConnectGuide } from './CarrierConnectGuide';
import { type ConnectReceipt } from './connect-result';
import { ConnectWarehouse, useConnectWarehouse } from './ConnectWarehouse';
import { SupportGrantNotice, type SupportGrantContext } from './SupportGrantNotice';

interface Props {
  shopId: string;
  support?: SupportGrantContext;
  shopName: string;
  token: string | null;
  onAccepted: (receipt: ConnectReceipt) => void;
  /** `unsure` is true when a sent request may have been committed without acknowledgement. */
  onDismiss: (unsure: boolean) => void;
  /** A request still in flight when the dialog closed has settled; its result is not shown. */
  onOrphanSettled: () => void;
  /** Leaves for the catalog; `unsure` as for onDismiss. */
  onOpenCatalog: (carrier: ConnectCarrier, unsure: boolean) => void;
  /** Clears the local session before the sign-in link navigates. */
  onSignIn: () => void;
}

const LABEL = 'block text-sm font-semibold text-(--text-primary)';
const ERROR = 'text-sm text-(--status-risk-text)';

export function ConnectAccountDialog(props: Props) {
  const { shopId, shopName, token, onAccepted, onDismiss, onOrphanSettled } = props;
  // The credential lives only in this component's memory; unmounting discards it.
  const [draft, setDraft] = useState<ConnectDraft>(EMPTY_DRAFT);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState<(Failure & { afterUnknown: boolean }) | null>(null);
  const [sending, setSending] = useState(false);
  // B4: kept only while the outcome is unknown; a retry replays exactly this command.
  const [pending, setPending] = useState<ConnectCommand | null>(null);
  // Once an outcome was unknown, an account may exist even if a later attempt is rejected.
  const [uncertain, setUncertain] = useState(false);
  const alive = useRef(true);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const clearToken = () => setDraft((d) => ({ ...d, token: '' }));
  const busy = sending || pending !== null;
  const warehouse = useConnectWarehouse(token, shopId, busy, clearToken);
  const link = useGhnLink({
    token,
    draft,
    onAccepted,
    onOrphanSettled,
    enabled: !props.support,
  });
  const otpMode = link.method === 'otp';
  // Support staff connect by token only: owner OTP linking is never offered under a support grant.
  const tabbed = !props.support && draft.carrier_code === 'GHN' && link.environments.length > 0;
  const locked = busy || warehouse.view.kind === 'expired' || (otpMode && link.locked);
  const unsure = () => sending || uncertain || link.possiblyCommitted();
  const dismiss = () => onDismiss(unsure());
  const dialogRef = useDialogFocus(true, dismiss);

  useEffect(() => {
    if (failure && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [failure]);

  const set = (field: keyof ConnectDraft, value: string) => {
    if (locked) return;
    const changeEnvironment = field === 'environment' && value !== draft.environment;
    if (field === 'external_account_ref' && value.trim() !== draft.external_account_ref.trim())
      link.clearStoreRefusal();
    setDraft((d) => ({ ...d, ...(changeEnvironment && { token: '' }), [field]: value }));
    setErrors((e) => ({
      ...e,
      [field]: undefined,
      ...(changeEnvironment && { token: undefined }),
    }));
    if (changeEnvironment) setFailure(null);
  };

  const setCarrier = (carrier: ConnectCarrier) => {
    if (locked || carrier === draft.carrier_code) return;
    link.leaveCarrier();
    setDraft((d) => ({ ...d, carrier_code: carrier, token: '', external_account_ref: '' }));
    setFailure(null);
    setErrors({});
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (sending || warehouse.view.kind === 'loading' || warehouse.view.kind === 'expired') return;
    if (otpMode) return link.run();
    const replaying = pending !== null;
    let command = pending;
    if (!command) {
      const local = validateDraft(draft);
      if (Object.keys(local).length) {
        setErrors(local);
        setFailure(null);
        document.getElementById(`car-acc-${Object.keys(local)[0]}`)?.focus();
        return;
      }
      command = { key: newIdempotencyKey(), draft, body: connectBody(draft, shopId) };
    }
    setPending(command);
    setSending(true);
    const result = await connectAccount(
      token,
      command.key,
      command.body,
      props.support ? shopId : undefined
    );
    // Dismissed meanwhile: this attempt belongs to no dialog; only refresh what the server holds.
    if (!alive.current) return onOrphanSettled();
    setSending(false);
    if (result.ok)
      return onAccepted({
        ...result.data,
        alias: command.draft.alias.trim(),
        carrier: command.draft.carrier_code,
        environment: command.draft.environment,
      });
    if (result.kind === 'unknown') {
      setUncertain(true);
      setDraft(command.draft);
      setErrors({});
      setFailure({ ...result, afterUnknown: false });
      return;
    }
    setPending(null);
    if (result.kind === 'forbidden' || result.kind === 'expired' || result.kind === 'mfa_required')
      setDraft((d) => ({ ...d, token: '' }));
    setErrors(
      result.kind === 'invalid'
        ? result.fields
        : result.kind === 'alias_conflict'
          ? { alias: 'Tên gợi nhớ này đã được dùng. Chọn tên khác.' }
          : {}
    );
    // Uncertainty lasts for this dialog: no later rejection can prove nothing was saved.
    setFailure({ ...result, afterUnknown: uncertain || replaying });
  };

  const field = (name: keyof ConnectDraft, label: string, input: React.ReactNode) => (
    <div className="min-w-0 space-y-1">
      <label htmlFor={`car-acc-${name}`} className={LABEL}>
        {label}
      </label>
      {input}
      {errors[name] && (
        <p id={`car-acc-${name}-error`} className={ERROR}>
          {errors[name]}
        </p>
      )}
    </div>
  );
  const inputProps = (name: keyof ConnectDraft) => ({
    id: `car-acc-${name}`,
    value: draft[name],
    readOnly: locked,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(name, e.target.value),
    'aria-invalid': Boolean(errors[name]),
    'aria-describedby': errors[name] ? `car-acc-${name}-error` : undefined,
    className: 'modern-input min-h-11',
  });

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-account-title"
      aria-describedby={
        props.support
          ? 'connect-account-description connect-support-notice'
          : 'connect-account-description'
      }
      className="fixed inset-0 z-50 flex items-center justify-center bg-(--text-primary)/70 p-3 sm:p-4"
      data-testid="connect-account-dialog"
    >
      <Tabs
        asChild
        value={link.method}
        onValueChange={(method) => {
          if (busy || warehouse.view.kind === 'loading') return;
          clearToken();
          setFailure(null);
          setErrors({});
          link.choose(method);
        }}
      >
        <form
          noValidate
          onSubmit={submit}
          className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-popover"
        >
          <DialogHeader className="relative shrink-0 gap-1.5 px-4 pr-14 sm:px-6 sm:pr-16">
            <h2 id="connect-account-title" className="text-lg font-bold leading-tight">
              Kết nối tài khoản hãng
            </h2>
            <p id="connect-account-description" className="text-sm text-(--text-secondary)">
              Chọn hãng và phương thức kết nối trên Ship Dễ.
            </p>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="absolute top-3 right-3 size-11 min-h-11"
              aria-label="Đóng"
              title="Đóng"
              onClick={dismiss}
            >
              <X aria-hidden="true" />
            </Button>
          </DialogHeader>
          {props.support && (
            <div className="shrink-0 px-4 pt-3 sm:px-6">
              <SupportGrantNotice id="connect-support-notice" grant={props.support} />
            </div>
          )}
          <DialogBody ref={bodyRef} className="space-y-3 overscroll-contain px-4 sm:px-6">
            {!otpMode && failure && (
              <ConnectSubmissionFailure failure={failure} onSignIn={props.onSignIn} />
            )}
            {draft.carrier_code === 'GHN' && (
              <GhnLinkFeedback link={link} onSignIn={props.onSignIn} />
            )}
            <CarrierConnectGuide
              carrier={draft.carrier_code}
              environment={draft.environment}
              locked={locked}
              onChange={setCarrier}
              showTokenHelp={!otpMode}
              onCatalog={
                props.support ? undefined : () => props.onOpenCatalog(draft.carrier_code, unsure())
              }
            />
            {tabbed && (
              <TabsList aria-label="Phương thức kết nối GHN">
                <TabsTrigger value="token" disabled={otpMode && link.locked}>
                  Dán token
                </TabsTrigger>
                <TabsTrigger
                  className="whitespace-normal text-left"
                  value="otp"
                  disabled={!otpMode && locked}
                >
                  Kết nối bằng OTP (khuyên dùng)
                </TabsTrigger>
              </TabsList>
            )}
            <ConnectWarehouse
              support={Boolean(props.support)}
              state={warehouse}
              locked={locked}
              shopName={shopName}
              warehouseId={draft.warehouse_id ?? ''}
              error={errors.warehouse_id}
              onChange={(value) => set('warehouse_id', value)}
              onSignIn={props.onSignIn}
            />
            {field('alias', 'Tên gợi nhớ', <input {...inputProps('alias')} maxLength={128} />)}
            {tabbed ? (
              <TabsContent className="space-y-3" value={link.method} tabIndex={-1}>
                <ConnectMethodFields
                  {...{ draft, errors, field, inputProps, link, locked }}
                  observeOnly={Boolean(props.support)}
                  onChange={set}
                />
              </TabsContent>
            ) : (
              <div className="space-y-3">
                <ConnectMethodFields
                  {...{ draft, errors, field, inputProps, link, locked }}
                  observeOnly={Boolean(props.support)}
                  onChange={set}
                />
              </div>
            )}
          </DialogBody>
          <ConnectMethodFooter
            link={link}
            sending={sending}
            retry={pending !== null}
            warehouseUnavailable={
              warehouse.view.kind === 'loading' || warehouse.view.kind === 'expired'
            }
            dismiss={dismiss}
          />
        </form>
      </Tabs>
    </div>
  );
}
