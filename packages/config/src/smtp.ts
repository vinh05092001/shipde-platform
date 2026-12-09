import { connect } from 'node:net';
import { connect as secureConnect } from 'node:tls';
import type { Duplex } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { isMailbox, parseSender, type DeliverySettings } from './delivery.js';

export type DeliveryResult =
  | { outcome: 'SENT'; providerMessageId: string }
  | {
      outcome: 'FAILED' | 'UNKNOWN' | 'NOT_CONFIGURED';
      errorCode: string;
      providerMessageId?: null;
    };
export interface EmailContent {
  to: string;
  subject: string;
  body: string;
  submissionId?: string;
}
export interface SmtpSockets {
  open(host: string, port: number, secure: boolean): Duplex;
  upgrade(socket: Duplex, host: string): Duplex;
}
const sockets: SmtpSockets = {
  open: (host, port, secure) =>
    secure
      ? secureConnect({ host, port, servername: host, rejectUnauthorized: true })
      : connect({ host, port }),
  upgrade: (socket, host) => secureConnect({ socket, servername: host, rejectUnauthorized: true }),
};
class Rejected extends Error {}

// Consume one complete (possibly multiline and fragmented) reply for each command.
class Replies {
  private buffer = '';
  private readonly chunks;
  constructor(private readonly socket: Duplex) {
    this.chunks = socket.iterator({ destroyOnReturn: false });
  }
  detach() {
    return this.chunks.return?.();
  }
  async expect(code: number, command?: string) {
    if (command !== undefined) this.socket.write(command + '\r\n');
    let reply = '';
    for (;;) {
      const end = this.buffer.indexOf('\r\n');
      if (end < 0) {
        const chunk = await this.chunks.next();
        if (chunk.done) throw new Error('EOF');
        this.buffer += chunk.value.toString('utf8');
      } else {
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 2);
        if (/^[45]\d\d[ -]/.test(line)) throw new Rejected();
        if (Number(line.slice(0, 3)) !== code || !/^\d{3}[ -]/.test(line))
          throw new Error('Invalid reply');
        reply += line + '\n';
        if (line[3] === ' ') return reply.trimEnd();
      }
      if (reply.length + this.buffer.length > 16384) throw new Error('Reply too long');
    }
  }
}

function encodeHeader(value: string) {
  // RFC 2047 encoded words fit on folded header lines, including four-byte UTF-8 characters.
  return (value.match(/[\s\S]{1,10}/gu) ?? [])
    .map((part) => '=?UTF-8?B?' + Buffer.from(part).toString('base64') + '?=')
    .join('\r\n ');
}
const failed = (): DeliveryResult => ({ outcome: 'FAILED', errorCode: 'EMAIL_DELIVERY_FAILED' });

export async function sendSmtp(
  config: DeliverySettings & { NOTIFICATION_EMAIL_PROVIDER_MODE?: string },
  mail: EmailContent,
  factory = sockets
): Promise<DeliveryResult> {
  if (config.NOTIFICATION_EMAIL_PROVIDER_MODE !== 'smtp')
    return {
      outcome: 'NOT_CONFIGURED',
      errorCode: 'EMAIL_PROVIDER_NOT_CONFIGURED',
      providerMessageId: null,
    };
  const {
    SMTP_HOST: host,
    SMTP_PORT: port,
    SMTP_SECURE: secure,
    SMTP_USER: user,
    SMTP_PASS: pass,
    SMTP_TIMEOUT_MS: timeout,
  } = config;
  const sender = parseSender(config.SMTP_FROM ?? '');
  if (!host || !port || !secure || !user || !pass || !sender || !timeout)
    return {
      outcome: 'NOT_CONFIGURED',
      errorCode: 'SMTP_TRANSPORT_UNPROVISIONED',
      providerMessageId: null,
    };
  if (!isMailbox(mail.to)) return failed();
  let socket: Duplex | undefined;
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    socket?.destroy(new Error('Deadline'));
  }, timeout);
  try {
    socket = factory.open(host, port, secure === 'tls');
    let replies = new Replies(socket);
    await replies.expect(220);
    let capabilities = await replies.expect(250, 'EHLO shipde.local');
    if (secure === 'starttls') {
      if (!/^250[ -]STARTTLS$/im.test(capabilities)) return failed();
      await replies.expect(220, 'STARTTLS');
      await replies.detach();
      socket = factory.upgrade(socket, host);
      replies = new Replies(socket);
      capabilities = await replies.expect(250, 'EHLO shipde.local');
    }
    const auth =
      /^250[ -]AUTH[ =]([^\n]+)/im.exec(capabilities)?.[1].toUpperCase().split(/\s+/) ?? [];
    if (auth.includes('PLAIN')) {
      await replies.expect(
        235,
        'AUTH PLAIN ' + Buffer.from('\0' + user + '\0' + pass).toString('base64')
      );
    } else if (auth.includes('LOGIN')) {
      await replies.expect(334, 'AUTH LOGIN');
      await replies.expect(334, Buffer.from(user).toString('base64'));
      await replies.expect(235, Buffer.from(pass).toString('base64'));
    } else return failed();
    await replies.expect(250, 'MAIL FROM:<' + sender.address + '>');
    await replies.expect(250, 'RCPT TO:<' + mail.to + '>');
    await replies.expect(354, 'DATA');
    const body =
      Buffer.from(mail.body)
        .toString('base64')
        .match(/.{1,76}/g)
        ?.join('\r\n') ?? '';
    const message = [
      'From: ' + (sender.name ? encodeHeader(sender.name) + ' ' : '') + '<' + sender.address + '>',
      'To: <' + mail.to + '>',
      'Subject: ' + encodeHeader(mail.subject),
      'Date: ' + new Date().toUTCString(),
      'Message-ID: <' + randomUUID() + '@' + sender.address.split('@')[1] + '>',
      ...(mail.submissionId && /^[a-zA-Z0-9:-]{1,128}$/.test(mail.submissionId)
        ? ['X-ShipDe-Submission-Id: ' + mail.submissionId]
        : []),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      body,
      '.',
    ].join('\r\n');
    const ack = await replies.expect(250, message);
    // SES returns "Ok <id>"; Postfix/Brevo can prefix the id with "queued as".
    const queued = /\bqueued as\s+<?([a-z0-9][a-z0-9_.@-]{0,254})>?$/i.exec(ack);
    const accepted = /^250 (?:2\.0\.0 )?ok:?\s+<?([a-z0-9][a-z0-9_.@-]{0,254})>?$/i.exec(ack);
    const id = queued?.[1] ?? (accepted && /[0-9@]/.test(accepted[1]) ? accepted[1] : undefined);
    return id
      ? { outcome: 'SENT', providerMessageId: id }
      : { outcome: 'UNKNOWN', errorCode: 'MISSING_PROVIDER_MESSAGE_ID' };
  } catch (err) {
    if (timedOut) return { outcome: 'UNKNOWN', errorCode: 'PROVIDER_TIMEOUT' };
    if (!(err instanceof Rejected))
      return { outcome: 'UNKNOWN', errorCode: 'TRANSPORT_EXCEPTION_UNKNOWN' };
    return failed();
  } finally {
    clearTimeout(deadline);
    socket?.destroy();
  }
}
