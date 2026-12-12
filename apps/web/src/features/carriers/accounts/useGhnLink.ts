import { useEffect, useRef, useState } from 'react';
import type { ConnectReceipt } from './connect-result';
import { type ConnectDraft, type Environment, validateDraft } from './form';
import {
  availableEnvironments,
  type Challenge,
  checkGhnLink,
  isGhnOtp,
  type LinkIntent,
  LinkFailure,
  secondsLeft,
  sendGhnOtp,
  validateLinkIntent,
  verifyGhnOtp,
} from './ghn-link-api';

type ActiveChallenge = Challenge & Pick<LinkIntent, 'alias' | 'environment'>;

function readClock() {
  return Date.now();
}

export function useGhnLink(props: {
  token: string | null;
  draft: ConnectDraft;
  onAccepted: (receipt: ConnectReceipt) => void;
  onOrphanSettled: () => void;
  /** False under a support grant: support staff connect by token only, so OTP is never offered. */
  enabled?: boolean;
}) {
  const { token, draft } = props;
  const enabled = props.enabled ?? true;
  const [fetchedEnvironments, setEnvironments] = useState<Environment[]>([]);
  const environments = enabled ? fetchedEnvironments : [];
  const [method, setMethod] = useState<'token' | 'otp'>('token');
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [challenge, setChallenge] = useState<ActiveChallenge | null>(null);
  const [failure, setFailure] = useState<LinkFailure['code'] | null>(null);
  const [error, setError] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [pending, setPending] = useState(false);
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(0);
  const [chosenEnv, setEnvironment] = useState<Environment | null>(null);
  const inFlight = useRef(false);
  const checking = useRef(false);
  const codeField = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!enabled || draft.carrier_code !== 'GHN') return;
    const abort = new AbortController();
    void availableEnvironments(token, abort.signal).then((value) => {
      if (!abort.signal.aborted) setEnvironments(value);
    });
    return () => abort.abort();
  }, [draft.carrier_code, token, enabled]);

  const expiry = challenge?.expires_at ?? 0;
  const nextSend = Math.max(retryAt, challenge?.resend_at ?? 0);
  useEffect(() => {
    if (method !== 'otp' || Math.max(expiry, nextSend) <= now || waiting) return;
    const timer = window.setTimeout(() => setNow(readClock()), 500);
    return () => clearTimeout(timer);
  }, [method, now, expiry, nextSend, waiting]);

  useEffect(() => {
    if (challenge) codeField.current?.focus();
  }, [challenge]);

  const fallbackEnv = environments.includes(draft.environment)
    ? draft.environment
    : environments[0];
  const environment = chosenEnv && environments.includes(chosenEnv) ? chosenEnv : fallbackEnv;
  const remaining = secondsLeft(expiry, now);
  const cooldown = secondsLeft(nextSend, now);
  const denied = failure === 'EXPIRED_SESSION' || failure === 'FORBIDDEN';
  const mayVerify =
    !!challenge &&
    !waiting &&
    remaining > 0 &&
    (!failure || failure === 'OTP_NOT_VALID' || failure === 'OTP_RESEND_COOLDOWN');

  function choose(next: string) {
    if (inFlight.current || pending || waiting || (next !== 'otp' && next !== 'token')) return;
    if (next === 'otp' && environments.length === 0) return;
    setMethod(next);
    setNow(readClock());
    setPhone('');
    setOtp('');
    setChallenge(null);
    setFailure(null);
    setError('');
  }

  async function run(action: 'submit' | 'resend' | 'recheck' = 'submit') {
    const recheck = action === 'recheck';
    if (method !== 'otp' || inFlight.current || pending || denied || recheck !== waiting) return;
    if (recheck && !challenge) return;
    const verify = !!challenge && action !== 'resend';
    const time = readClock();
    const shop = draft.external_account_ref.trim();
    const alias = draft.alias.trim().normalize('NFC');
    if (verify && !recheck) {
      if (!mayVerify || time >= expiry) return setNow(time);
      if (!isGhnOtp(otp)) return setError('Nhập mã OTP gồm 4–8 chữ số.');
    } else if (!verify) {
      if (!environment) return;
      if (time < nextSend) return;
      const issue = validateDraft(draft).alias ?? validateLinkIntent(phone.trim(), shop);
      if (issue) return setError(issue);
    }
    inFlight.current = true;
    checking.current = verify;
    setPending(true);
    setFailure(null);
    setError('');
    if (verify) setOtp('');
    try {
      if (verify && challenge) {
        const result = recheck
          ? await checkGhnLink(token, challenge.link_id)
          : await verifyGhnOtp(token, challenge.link_id, otp);
        if (!alive.current) return props.onOrphanSettled();
        if (result.status === 'CONNECTED') {
          props.onAccepted({
            method: 'ghn-otp',
            resource_id: result.account_id,
            alias: challenge.alias,
            carrier: 'GHN',
            environment: challenge.environment,
          });
          return;
        }
        setWaiting(true);
        setPhone('');
      } else if (environment) {
        const receipt = await sendGhnOtp(token, {
          phone: phone.trim(),
          shop_id: Number(shop),
          environment,
          alias,
          ...(draft.warehouse_id && { warehouse_id: draft.warehouse_id }),
        });
        if (alive.current) {
          setChallenge({ ...receipt, alias, environment });
          setNow(readClock());
          setOtp('');
        }
      }
    } catch (err) {
      if (!alive.current) {
        if (verify) props.onOrphanSettled();
        return;
      }
      const issue = err instanceof LinkFailure ? err : new LinkFailure('UNKNOWN');
      const failedAt = readClock();
      if (
        recheck ||
        issue.code === 'LINK_RECONCILING' ||
        (verify &&
          (issue.code === 'UNKNOWN' ||
            issue.code === 'CARRIER_LINKING_UNAVAILABLE' ||
            issue.code === 'CARRIER_ACCOUNT_ALIAS_CONFLICT'))
      ) {
        setWaiting(true);
        setPhone('');
      } else if (!verify && issue.code === 'CARRIER_LINKING_UNAVAILABLE') {
        setEnvironments([]);
        chooseTokenAfterDisable();
      } else if (!verify && (issue.code === 'UNKNOWN' || issue.code === 'OTP_RESEND_COOLDOWN')) {
        setRetryAt(failedAt + 60_000);
      } else if (issue.code === 'EXPIRED_SESSION' || issue.code === 'FORBIDDEN') {
        setChallenge(null);
        setPhone('');
        setOtp('');
      }
      setFailure(issue.code);
      setNow(failedAt);
    } finally {
      inFlight.current = false;
      checking.current = false;
      if (alive.current) setPending(false);
    }
  }

  function chooseTokenAfterDisable() {
    setMethod('token');
    setChallenge(null);
    setPhone('');
    setOtp('');
  }

  return {
    method,
    choose,
    environments,
    environment,
    setEnvironment,
    phone,
    setPhone,
    otp,
    setOtp,
    challenge,
    failure,
    clearStoreRefusal: () => {
      setFailure((current) => (current === 'CARRIER_STORE_ALREADY_LINKED' ? null : current));
    },
    error,
    waiting,
    pending,
    remaining,
    cooldown,
    denied,
    mayVerify,
    codeField,
    locked: pending || waiting || !!challenge || denied,
    possiblyCommitted: () => checking.current || waiting,
    edit: () => {
      if (inFlight.current || waiting || denied || !challenge) return;
      setRetryAt(nextSend);
      setChallenge(null);
      setFailure(null);
      setOtp('');
      setError('');
      setNow(readClock());
    },
    leaveCarrier: () => {
      choose('token');
      setEnvironments([]);
    },
    run,
  };
}
