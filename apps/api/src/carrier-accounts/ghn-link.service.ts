import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { GHN_PRODUCTION, GHN_STAGING } from '@shipde/config';
import type { Prisma, GhnPendingLink } from '@prisma/client';
import { PlatformSettingsRuntime } from '../platform-settings/platform-settings-runtime';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { GhnAffiliate } from '../ghn/ghn-affiliate';
import { ConnectQueueConsumer } from './connect-consumer';
import { ConnectionTestService } from './connection-test.service';
import { CarrierVault } from './carrier-vault';
import { VerificationQueue } from './verification-queue';
import {
  assertLiveSession,
  authorizeTarget,
  loadGrants,
  type Grants,
} from './carrier-account-scope';
import { createAccount, keyHash } from './carrier-account-store';
import { CARRIER_PROBE, type CarrierProbe } from './carrier-probe';

import {
  reserveChallenge,
  scoped,
  address,
  audit,
  type Scope,
  verifiedShopBinding,
  confirmShopAccess,
} from './ghn-link-store';
import { invalid, linkError, startInput, unavailable, verifyInput } from './ghn-link-input';

type Tx = Prisma.TransactionClient;
const reconcile = { status: 'RECONCILE' } as const;
const expired = () => linkError(410, 'OTP_EXPIRED', 'Mã đã hết hạn. Hãy yêu cầu mã mới.');
const limit = (reason?: string | null) =>
  linkError(
    429,
    'OTP_ATTEMPT_LIMIT',
    [reason, 'Đã quá số lần xác nhận. Hãy yêu cầu mã mới.'].filter(Boolean).join(' ')
  );
export const GHN_AFFILIATE_CLIENT = Symbol('GHN affiliate client factory');

@Injectable()
export class GhnLinkService {
  constructor(
    @Inject(PrismaService) private db: PrismaService,
    @Inject(RbacService) private rbac: RbacService,
    @Inject(PlatformSettingsRuntime) private settings: PlatformSettingsRuntime,
    @Inject(CarrierVault) private vault: CarrierVault,
    @Inject(CARRIER_PROBE) private probe: CarrierProbe,
    @Inject(VerificationQueue) private queue: VerificationQueue,
    @Inject(ConnectQueueConsumer) private consumer: ConnectQueueConsumer,
    @Inject(ConnectionTestService) private tests: ConnectionTestService,
    @Inject(GHN_AFFILIATE_CLIENT) private client: (base: string) => GhnAffiliate
  ) {}

  async environments() {
    return [...(await this.partners(this.db)).keys()];
  }

  private async partners(db: Tx) {
    const partners = new Map<string, { token: string; shopId: string }>();
    if (this.vault.ready && (await this.settings.flag('ghn_otp_linking', db))) {
      for (const env of ['sandbox', 'production']) {
        if (!this.probe.canProbe(env, 'GHN')) continue;
        const partner = await this.settings.ghnPartner(env, db);
        if (partner) partners.set(env, partner);
      }
    }
    return partners;
  }
  private transaction<T>(actor: ActorContext, run: (tx: Tx, s: Scope, g: Grants) => Promise<T>) {
    const s = scoped(actor);
    const runOnce = () =>
      this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM merchants WHERE id=${s.merchant_id}::uuid FOR NO KEY UPDATE`;
          const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
          await assertLiveSession(tx, actorSnapshot);
          return run(tx, s, await loadGrants(tx, actorSnapshot, permSet));
        },
        { isolationLevel: 'RepeatableRead' }
      );
    return runOnce().catch((err: unknown) => {
      const e = err as { code?: string; meta?: { code?: string } };
      if (e?.code === 'P2034' || e?.meta?.code === '40001') return runOnce();
      throw err;
    });
  }

  async start(actor: ActorContext, body: unknown) {
    const { link, phone, partner } = await this.transaction(actor, async (tx, s, g) => {
      const partners = await this.partners(tx);
      if (!partners.size) return unavailable();
      const { phone, ...intent } = startInput(body);
      await authorizeTarget(tx, g, s.merchant_id, s.merchant_id, intent.warehouse_id);
      const partner = partners.get(intent.environment) ?? unavailable();
      const link = await reserveChallenge(tx, s, this.vault, partner.shopId, { phone, ...intent });
      return { link, phone, partner };
    });
    const client = this.client(link.environment === 'production' ? GHN_PRODUCTION : GHN_STAGING);
    const sent = await client.sendOtp(partner, phone);
    const s = scoped(actor);
    const expires =
      sent.kind === 'SENT' ? new Date(link.sent_at.getTime() + sent.ttl * 1000) : null;
    const state = expires ? 'PENDING' : 'FAILED';
    await this.db.$transaction(async (tx) => {
      const result = await tx.ghnPendingLink.updateMany({
        where: { ...s, id: link.id, state: 'SENDING' },
        data: { state, expires_at: expires },
      });
      if (!result.count) return expired();
      if (!expires) await audit(tx, s, link.id, 'failed', state);
    });
    if (sent.kind === 'REFUSED')
      return linkError(400, sent.code, sent.reason ?? 'GHN từ chối gửi mã.');
    if (!expires || sent.kind !== 'SENT') return unavailable();
    return {
      link_id: link.id + '.' + this.vault.seal(address(s, link.id), phone),
      masked_phone: link.masked_phone,
      ttl: sent.ttl,
      expires_at: expires.toISOString(),
      resend_at: new Date(link.sent_at.getTime() + 60000).toISOString(),
    };
  }

  async verify(actor: ActorContext, body: unknown, correlationId: string) {
    const s = scoped(actor);
    const prepared = await this.transaction(actor, async (tx, s, g) => {
      const partners = await this.partners(tx);
      if (!partners.size) return unavailable();
      const input = verifyInput(body);
      const link = await tx.ghnPendingLink.findFirst({ where: { ...s, id: input.id } });
      if (!link) return linkError(404, 'LINK_NOT_FOUND', 'Không tìm thấy yêu cầu kết nối.');
      await authorizeTarget(tx, g, s.merchant_id, s.merchant_id, link.warehouse_id);
      const partner = partners.get(link.environment) ?? unavailable();
      if (partner.shopId !== link.partner_shop_id) return unavailable();
      if (['VERIFIED', 'GRANTED', 'RECONCILE', 'SUBMITTING'].includes(link.state))
        return { link, partner };
      // A check without an OTP can resume a grant but must never dispatch one.
      if (input.otp === undefined) return null;
      if (link.attempts >= 5) return limit();
      if (link.state === 'PENDING' && link.expires_at && link.expires_at <= new Date()) {
        await tx.ghnPendingLink.update({
          where: { ...s, id: link.id, state: 'PENDING' },
          data: { state: 'EXPIRED' },
        });
        await audit(tx, s, link.id, 'failed', 'OTP_EXPIRED');
        return { link, partner, expired: true };
      }
      if (!link.expires_at || link.state !== 'PENDING') return expired();
      let phone: string;
      try {
        phone = this.vault.open(address(s, link.id), input.sealed);
      } catch {
        return invalid();
      }
      // Commit the uncertain state before I/O. A retry after a crash only probes.
      await tx.ghnPendingLink.update({
        where: { id: link.id, ...s, state: 'PENDING' },
        data: { state: 'SUBMITTING', attempts: { increment: 1 } },
      });
      return { link, partner, phone, otp: input.otp };
    });
    if (!prepared) return reconcile;
    if ('expired' in prepared && prepared.expired) return expired();
    const { link, partner } = prepared;
    if (link.state === 'VERIFIED') return this.accountResult(link);
    let granted = link.state === 'GRANTED';
    if (prepared.phone && prepared.otp) {
      const client = this.client(link.environment === 'production' ? GHN_PRODUCTION : GHN_STAGING);
      const answer = await client.join(partner, prepared.phone, prepared.otp, Number(link.shop_id));
      if (answer.kind === 'REFUSED') {
        const retry = answer.code === 'OTP_NOT_VALID' && link.attempts + 1 < 5;
        await this.db.$transaction(async (tx) => {
          await tx.ghnPendingLink.updateMany({
            where: { id: link.id, ...s, state: 'SUBMITTING' },
            data: { state: retry ? 'PENDING' : 'FAILED' },
          });
          await audit(tx, s, link.id, 'failed', answer.code);
        });
        if (!retry && answer.code === 'OTP_NOT_VALID') return limit(answer.reason);
        return linkError(
          400,
          answer.code,
          answer.reason ??
            (answer.code === 'CLIENT_NOT_BELONG_OF_SHOP'
              ? 'Số điện thoại không phải của chủ cửa hàng GHN.'
              : 'Mã OTP không đúng hoặc đã hết hạn.')
        );
      }
      granted = answer.kind === 'GRANTED';
      await this.db.ghnPendingLink.updateMany({
        where: { ...s, id: link.id, state: 'SUBMITTING' },
        data: { state: granted ? 'GRANTED' : 'RECONCILE' },
      });
    }
    if (!granted) {
      // A shared partner can already see another merchant's store. Record the exact-shop lookup,
      // and require independent evidence before recovering a binding.
      const { visible, versionId } = await confirmShopAccess(
        this.db,
        link,
        partner.token,
        this.probe,
        this.vault
      );
      const recovered = await this.transaction(actor, async (tx, s, g) => {
        await authorizeTarget(tx, g, s.merchant_id, s.merchant_id, link.warehouse_id);
        if (versionId && (await verifiedShopBinding(tx, link))?.version_id === versionId) {
          const changed = await tx.ghnPendingLink.updateMany({
            where: {
              ...s,
              id: link.id,
              OR: [
                { state: 'RECONCILE' },
                { state: 'SUBMITTING', expires_at: { lte: new Date() } },
              ],
            },
            data: { state: 'GRANTED' },
          });
          if (changed.count) return true;
        }
        await audit(
          tx,
          s,
          link.id,
          'failed',
          visible ? 'VISIBLE_GRANT_UNCONFIRMED' : 'SHOP_UNVERIFIED'
        );
        return false;
      });
      if (!recovered) return reconcile;
    }
    const accountId = await this.transaction(actor, async (tx, s, g) => {
      await authorizeTarget(tx, g, s.merchant_id, s.merchant_id, link.warehouse_id);
      const current = await tx.ghnPendingLink.findFirstOrThrow({ where: { ...s, id: link.id } });
      if (current.account_id) return current.account_id;
      const accepted = await createAccount(
        tx,
        { vault: this.vault, queue: this.queue },
        { merchantId: s.merchant_id, userId: s.user_id, correlationId },
        {
          shop_id: s.merchant_id,
          warehouse_id: link.warehouse_id,
          external_account_ref: link.shop_id,
          environment: link.environment,
          carrier_code: 'GHN',
          permission_profile: 'OBSERVE',
          alias: link.alias,
          partnerShopId: partner.shopId,
        },
        { key_hash: keyHash(link.id), fingerprint: this.vault.fingerprint(s.merchant_id, link.id) }
      );
      await tx.ghnPendingLink.update({
        where: { ...s, id: link.id },
        data: { account_id: accepted.resource_id },
      });
      return accepted.resource_id;
    });
    // The durable connect job also runs if the HTTP process stops here.
    const prior = await this.db.carrierTestRequest.findFirst({
      where: { merchant_id: s.merchant_id, account_id: accountId, key_hash: keyHash(link.id) },
      select: { status: true },
    });
    if (prior?.status === 'FAILED')
      await this.tests.test(actor, accountId, randomUUID(), correlationId);
    else await this.consumer.run({ merchantId: s.merchant_id, accountId });
    return this.transaction(actor, async (tx, s, g) => {
      await authorizeTarget(tx, g, s.merchant_id, s.merchant_id, link.warehouse_id);
      const result = await this.accountResult({ ...link, account_id: accountId }, tx);
      if (result.status === 'CONNECTED') {
        const changed = await tx.ghnPendingLink.updateMany({
          where: { ...s, id: link.id, state: 'GRANTED' },
          data: { state: 'VERIFIED' },
        });
        if (changed.count) await audit(tx, s, link.id, 'verified', 'VERIFIED');
      }
      return result;
    });
  }
  private async accountResult(link: GhnPendingLink, db: Tx = this.db) {
    const active = await db.carrierAccount.findFirst({
      where: {
        id: link.account_id ?? '',
        external_account_ref: link.shop_id,
        environment: link.environment,
        merchant_id: link.merchant_id,
        warehouse_id: link.warehouse_id,
        carrier_code: 'GHN',
        status: 'ACTIVE',
        credential_mode: 'PLATFORM_PARTNER',
      },
      select: { id: true },
    });
    return active ? { status: 'CONNECTED' as const, account_id: active.id } : reconcile;
  }
}
