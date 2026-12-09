import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Duplex } from 'node:stream';
import { sendSmtp, type SmtpSockets } from '@shipde/config';

const settings = {
  NOTIFICATION_EMAIL_PROVIDER_MODE: 'smtp',
  SMTP_HOST: 'smtp.invalid',
  SMTP_PORT: 587,
  SMTP_USER: 'test-sender',
  SMTP_PASS: 'fixture',
  SMTP_FROM: 'Ship Dễ <sender@example.invalid>',
  SMTP_TIMEOUT_MS: 1000,
};
const mail = {
  to: 'recipient@example.invalid',
  subject: 'Thông báo',
  body: '.\r\nThông báo mới',
  submissionId: 'com09-email:fixture:1',
};

function server(auth: 'PLAIN' | 'LOGIN', final: string, denyAuth = false) {
  const commands: string[] = [];
  let encrypted = false;
  function socket() {
    return new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        const cmd = chunk.toString().slice(0, -2);
        commands.push(cmd);
        let response;
        if (cmd.startsWith('EHLO'))
          response = '250-fake\r\n250 ' + (encrypted ? 'AUTH ' + auth : 'STARTTLS');
        else if (cmd === 'STARTTLS') response = '220 Ready';
        else if (cmd === 'AUTH LOGIN' || cmd === Buffer.from(settings.SMTP_USER).toString('base64'))
          response = '334 Challenge';
        else if (
          cmd.startsWith('AUTH PLAIN') ||
          cmd === Buffer.from(settings.SMTP_PASS).toString('base64')
        )
          response = denyAuth ? '535 Not authorized' : '235 Authenticated';
        else if (cmd === 'DATA') response = '354 Continue';
        else if (cmd.startsWith('From:')) response = final;
        else response = '250 OK';
        if (response) {
          this.push(response.slice(0, 2));
          this.push(response.slice(2) + '\r\n');
        }
        done();
      },
    });
  }
  const factory: SmtpSockets = {
    open(_host, _port, secure) {
      encrypted = secure;
      const s = socket();
      s.push('220 Hello\r\n');
      return s;
    },
    upgrade(previous) {
      previous.destroy();
      encrypted = true;
      return socket();
    },
  };
  return { factory, commands };
}

for (const secure of ['starttls', 'tls'] as const) {
  test(
    'SMTP ' + secure + ' accepts only an acknowledged message and captures the provider id',
    async () => {
      const auth = secure === 'tls' ? 'PLAIN' : 'LOGIN';
      const { factory, commands } = server(
        auth,
        secure === 'tls' ? '250 Ok provider-123' : '250 2.0.0 Ok: queued as provider-123'
      );
      const result = await sendSmtp(
        { ...settings, SMTP_PORT: secure === 'tls' ? 465 : 587, SMTP_SECURE: secure },
        mail,
        factory
      );
      assert.deepEqual(result, { outcome: 'SENT', providerMessageId: 'provider-123' });
      assert.equal(commands.includes('STARTTLS'), secure === 'starttls');
      assert.ok(commands.some((cmd) => cmd.startsWith('AUTH ' + auth)));
      if (secure === 'starttls')
        assert.deepEqual(commands.slice(0, 4), [
          'EHLO shipde.local',
          'STARTTLS',
          'EHLO shipde.local',
          'AUTH LOGIN',
        ]);
      const data = commands.at(-1)!;
      assert.match(data, /X-ShipDe-Submission-Id: com09-email:fixture:1/);
      assert.ok(data.includes(Buffer.from(mail.body).toString('base64')));
    }
  );
}

test('SMTP maps an explicit auth rejection to FAILED before submitting a message', async () => {
  const { factory, commands } = server('PLAIN', '', true);
  assert.deepEqual(await sendSmtp({ ...settings, SMTP_SECURE: 'tls' }, mail, factory), {
    outcome: 'FAILED',
    errorCode: 'EMAIL_DELIVERY_FAILED',
  });
  assert.ok(!commands.includes('DATA'));
});
for (const [ack, code] of [
  ['', 'PROVIDER_TIMEOUT'],
  ['250 2.0.0 OK', 'MISSING_PROVIDER_MESSAGE_ID'],
]) {
  test('SMTP holds an ambiguous submission: ' + code, async () => {
    const { factory, commands } = server('PLAIN', ack);
    const result = await sendSmtp(
      { ...settings, SMTP_SECURE: 'tls', SMTP_TIMEOUT_MS: 60 },
      mail,
      factory
    );
    assert.deepEqual(result, { outcome: 'UNKNOWN', errorCode: code });
    assert.equal(commands.filter((c) => c === 'DATA').length, 1);
  });
}
