import { onAuthTokenChange } from '@/context/auth-events';
import {
  ownerChangeIn,
  ownerEpoch,
  sameOwner,
  stillOwns,
  storedOwner,
  type SessionOwner,
} from '@/features/claim-policies/session-request';
import { MAX_OVERLAP_SECONDS, UUID } from './api';

export interface FrozenRotate {
  accountId: string;
  overlapSeconds: number;
  key: string;
  requestId: string;
}

interface RotationSession {
  owner: SessionOwner;
  epoch: number;
  status: 'loading' | 'ready' | 'unavailable';
  fingerprint: string;
  commands: ReadonlyMap<string, FrozenRotate>;
}

const STORAGE_KEY = 'shipde.webhook-rotation.v1';
const listeners = new Set<() => void>();
let session: RotationSession | null = null;

function publish(next: RotationSession | null) {
  session = next;
  listeners.forEach((listener) => listener());
}

export function subscribePendingRotations(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function pendingRotationSession(owner: SessionOwner | null, epoch: number) {
  return session?.epoch === epoch && sameOwner(session.owner, owner) ? session : null;
}

function isFrozenRotate(value: unknown): value is FrozenRotate {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 4) return false;
  const { accountId, overlapSeconds, key, requestId } = value as Partial<FrozenRotate>;
  return (
    typeof accountId === 'string' &&
    UUID.test(accountId) &&
    typeof overlapSeconds === 'number' &&
    Number.isInteger(overlapSeconds) &&
    overlapSeconds >= 0 &&
    overlapSeconds <= MAX_OVERLAP_SECONDS &&
    typeof key === 'string' &&
    /^trk01-wh-rot-[a-f0-9]{32}$/.test(key) &&
    typeof requestId === 'string' &&
    /^trk01-req-[a-f0-9]{24}$/.test(requestId)
  );
}

function readCommands(fingerprint: string) {
  const commands = new Map<string, FrozenRotate>();
  const raw = sessionStorage.getItem(STORAGE_KEY);
  if (raw === null) return commands;
  const record = JSON.parse(raw) as { fingerprint?: unknown; commands?: unknown } | null;
  if (
    !record ||
    Object.keys(record).length !== 2 ||
    typeof record.fingerprint !== 'string' ||
    !/^[a-f0-9]{64}$/.test(record.fingerprint)
  ) {
    throw new Error('Invalid rotation metadata');
  }
  if (record.fingerprint !== fingerprint) {
    sessionStorage.removeItem(STORAGE_KEY);
    return commands;
  }
  if (!Array.isArray(record.commands) || !record.commands.every(isFrozenRotate)) {
    throw new Error('Invalid rotation commands');
  }
  for (const command of record.commands) {
    const account = command.accountId.toLowerCase();
    if (commands.has(account)) throw new Error('Duplicate rotation command');
    commands.set(account, command);
  }
  return commands;
}

export async function loadPendingRotations(owner: SessionOwner, epoch: number) {
  if (!stillOwns(owner, epoch) || pendingRotationSession(owner, epoch)) return;
  const loading: RotationSession = {
    owner,
    epoch,
    status: 'loading',
    fingerprint: '',
    commands: new Map(),
  };
  publish(loading);
  try {
    // This fingerprint cannot authenticate. The raw bearer and shop ID stay in memory here.
    const scope = JSON.stringify([STORAGE_KEY, owner.token, owner.merchantId]);
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope))
    );
    if (session !== loading || !stillOwns(owner, epoch)) return;
    const fingerprint = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const commands = readCommands(fingerprint);
    publish({ ...loading, status: 'ready', fingerprint, commands });
  } catch {
    if (session === loading && stillOwns(owner, epoch)) {
      publish({ ...loading, status: 'unavailable' });
    }
  }
}

function writeCommands(current: RotationSession, commands: Map<string, FrozenRotate>) {
  try {
    if (commands.size) {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          fingerprint: current.fingerprint,
          commands: Array.from(
            commands.values(),
            ({ accountId, overlapSeconds, key, requestId }) => ({
              accountId,
              overlapSeconds,
              key,
              requestId,
            })
          ),
        })
      );
    } else {
      sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    return false;
  }
  publish({ ...current, commands });
  return true;
}

export function rememberRotation(current: RotationSession, command: FrozenRotate) {
  if (session !== current || current.status !== 'ready') return false;
  const commands = new Map(current.commands);
  commands.set(command.accountId.toLowerCase(), command);
  return writeCommands(current, commands);
}

export function forgetRotation(owner: SessionOwner, epoch: number, command: FrozenRotate) {
  const current = pendingRotationSession(owner, epoch);
  const account = command.accountId.toLowerCase();
  if (current?.commands.get(account) !== command) return;
  const commands = new Map(current.commands);
  commands.delete(account);
  // If storage refuses removal, an explicit retry can still use the original key safely.
  writeCommands(current, commands);
}

export function clearPendingRotations() {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // A different owner cannot restore this fingerprint even if storage refuses removal.
  }
  publish(null);
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (ownerChangeIn(event)) clearPendingRotations();
  });
  onAuthTokenChange(() => {
    // AuthProvider emits an initial null before restoring its already-stored session.
    const owner = storedOwner();
    if (!owner?.merchantId) return clearPendingRotations();
    if (session && !sameOwner(session.owner, owner)) clearPendingRotations();
    void loadPendingRotations(owner, ownerEpoch());
  });
}
