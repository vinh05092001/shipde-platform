import { storedSessionToken } from '@/features/branch-activity/api';
import {
  type StatementUploadBody,
  type UploadResult,
  uploadStatement,
} from './statement-upload-api';

type Send = (token: string, body: StatementUploadBody) => Promise<UploadResult>;

/**
 * One card's uploads under one sign-in (D33). An answer is kept only while the card is mounted,
 * it is the newest upload, and the stored session is still the token it was sent with; otherwise
 * it resolves to null and the card shows nothing from it.
 */
export function createUploadSession(
  token: string,
  send: Send = uploadStatement,
  currentToken: () => string | null = storedSessionToken
) {
  let live = true;
  let latest = 0;
  return {
    end() {
      live = false;
    },
    async upload(body: StatementUploadBody): Promise<UploadResult | null> {
      const mine = ++latest;
      const result = await send(token, body);
      return live && mine === latest && currentToken() === token ? result : null;
    },
  };
}
