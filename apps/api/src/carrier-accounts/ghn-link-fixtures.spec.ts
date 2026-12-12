import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';

export async function testShop(db: PrismaService, tenants: string[]) {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({
    data: { id, name: 'GHN OTP', code: id, legal_name: 'GHN OTP', tax_code: '0312345678' },
  });
  return { id, owner: await testActor(db, id) };
}

export async function testActor(db: PrismaService, id: string) {
  const user = await db.user.create({
    data: {
      merchant_id: id,
      role: 'OWNER',
      status: 'active',
      full_name: 'GHN OTP',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: id, role: 'OWNER', st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      merchant_id: id,
      user_id: user.id,
      device_id: sid,
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + 3600000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}

export const intent = () => ({
  phone: '000' + randomInt(1000000, 9999999),
  shop_id: randomInt(1e12, 1e13),
  environment: 'sandbox',
  alias: randomUUID(),
});
export const otp = '001234';

export const partner = { token: randomUUID(), shopId: '17' };
export const settings = {
  enabled: true,
  configured: true,
  flag: async (key: string) => key === 'ghn_otp_linking' && settings.enabled,
  ghnPartner: async (env: string) => (env === 'sandbox' && settings.configured ? partner : null),
};
