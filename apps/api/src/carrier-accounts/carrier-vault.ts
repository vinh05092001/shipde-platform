import { isCarrierVaultKey } from '@shipde/config';
import { createHmac } from 'node:crypto';
import { decryptMfaSecret, encryptMfaSecret } from '../auth/totp.util';

type Address = { merchant_id: string; account_id: string; version_id: string };

export class CarrierVault {
  constructor(private readonly key?: Buffer) {}

  static fromEnvironment() {
    const hex = process.env.CARRIER_VAULT_KEY;
    return new CarrierVault(isCarrierVaultKey(hex) ? Buffer.from(hex, 'hex') : undefined);
  }

  /** False without a configured key: nothing can be sealed or opened (CAR-04 A2 D9). */
  get ready() {
    return this.key !== undefined;
  }

  private derive(...parts: string[]) {
    if (!this.key) throw new Error('Carrier vault unavailable');
    return createHmac('sha256', this.key).update(JSON.stringify(parts)).digest();
  }

  private versionKey(address: Address) {
    return this.derive('credential', address.merchant_id, address.account_id, address.version_id);
  }

  fingerprint(tenant: string, canonicalBody: string) {
    return this.derive('connect', tenant, canonicalBody).toString('hex');
  }

  /** Per-account versioned webhook signing secret (FEAT-TRK-01 D2/D9): derived on demand, never stored or logged. */
  webhookSecret(accountId: string, version = 1): Buffer {
    if (!Number.isInteger(version) || version < 1) {
      throw new Error('Invalid webhook secret version');
    }
    return this.derive('webhook', accountId.toLowerCase(), `v${version}`);
  }

  seal(address: Address, token: string) {
    return encryptMfaSecret(token, this.versionKey(address));
  }

  open(address: Address, ciphertext: string) {
    return decryptMfaSecret(ciphertext, this.versionKey(address));
  }

  sealPlatform(setting: string, revision: string, plaintext: string) {
    return encryptMfaSecret(plaintext, this.derive('platform-setting', setting, revision));
  }

  openPlatform(setting: string, revision: string, ciphertext: string) {
    return decryptMfaSecret(ciphertext, this.derive('platform-setting', setting, revision));
  }
}
