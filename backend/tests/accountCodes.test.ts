// Log-in by email or phone, and the 6-digit codes (ACCOUNT_CODES, ADRs 0013 and 0015): after the
// password on a new device (by SMS or email, the person chooses), at sign-up (by email or SMS),
// confirming the email later, and "Remember this phone or computer for 30 days".
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env, validateEnv } from '../src/config/env.js';
import { prisma } from '../src/lib/prisma.js';
import { redis } from '../src/lib/redis.js';
import {
  loginContact,
  maskEmail,
  maskPhone,
  parseIdentifier,
} from '../src/modules/auth/accountCodes.js';
import { sha256 } from '../src/lib/tokens.js';
import { PASSWORD, auth, testApp, uniqueEmail } from './helpers.js';

const app = testApp();
const WORKER1_PHONE = '+254700000004';

const login = (identifier: string, cookie?: string) => {
  const req = request(app).post('/api/auth/login');
  if (cookie) req.set('Cookie', cookie);
  return req.send({ identifier, password: PASSWORD });
};
const send = (challengeId: string, channel: 'sms' | 'email') =>
  request(app).post('/api/auth/login/send').send({ challengeId, channel });
const enter = (challengeId: string, code: string, rememberDevice = false) =>
  request(app).post('/api/auth/login/code').send({ challengeId, code, rememberDevice });
const wrongCode = (code: string) => (code === '000000' ? '111111' : '000000');
/** A Kenyan number nobody uses yet, as typed and as stored. */
const newPhone = () => {
  const digits = String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
  return { typed: `07${digits}`, e164: `+2547${digits}` };
};
const cookieNamed = (res: request.Response, name: string) =>
  [res.headers['set-cookie']].flat().find((c) => c?.startsWith(`${name}=`));

afterAll(async () => {
  env.ACCOUNT_CODES = false;
  env.OTP_DEMO_MODE = false;
  await prisma.$disconnect();
});

describe('email or phone number', () => {
  it('reads the ways people type a Kenyan number', () => {
    for (const typed of ['0712 345 678', '712345678', '+254 712-345-678', '254712345678']) {
      expect(parseIdentifier(typed)).toEqual({ kind: 'phone', phone: '+254712345678' });
    }
    expect(parseIdentifier(' Wanjiru@Gmail.com ')).toEqual({
      kind: 'email',
      email: 'wanjiru@gmail.com',
    });
    expect(parseIdentifier('0812345678')).toBeNull();
    expect(parseIdentifier('wanjiru@')).toBeNull();
  });

  it('masks addresses so only the owner recognises them', () => {
    expect(maskEmail('wanjiru@gmail.com')).toBe('wa•••@gmail.com');
    expect(maskEmail('bo@x.co')).toBe('b•••@x.co');
    expect(maskPhone('+254712345678')).toBe('07•• ••• 678');
  });

  it('says whether an account exists (a verified phone counts, an unknown one does not)', async () => {
    const check = (identifier: string) => request(app).post('/api/auth/check').send({ identifier });
    expect((await check('worker1@example.com').expect(200)).body).toEqual({
      exists: true,
      kind: 'email',
    });
    expect((await check('0700 000 004').expect(200)).body).toEqual({ exists: true, kind: 'phone' });
    expect((await check('0799 999 999').expect(200)).body.exists).toBe(false);
    expect((await check('nobody@example.com').expect(200)).body.exists).toBe(false);
    const bad = await check('hello').expect(400);
    expect(bad.body.error.code).toBe('identifier_invalid');
  });

  it('logs in with the phone number instead of the email (codes off)', async () => {
    const res = await login('0700000004').expect(200);
    expect(res.body.user.email).toBe('worker1@example.com');
  });

  it('a wrong password is "not right" whichever way the account is named', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ identifier: WORKER1_PHONE, password: 'wrong-password' })
      .expect(401);
    expect(res.body.error.code).toBe('wrong_credentials');
  });
});

describe('codes on', () => {
  beforeEach(() => {
    env.ACCOUNT_CODES = true;
  });
  afterEach(() => {
    env.ACCOUNT_CODES = false;
    env.OTP_DEMO_MODE = false;
  });

  it('after the password: a choice of SMS or email, masked, and no session yet', async () => {
    const res = await login('worker1@example.com').expect(200);
    expect(res.body).toMatchObject({
      codeRequired: true,
      firstName: 'Wanjiru',
      options: [
        { channel: 'sms', to: '07•• ••• 004' },
        { channel: 'email', to: 'wo•••@example.com' },
      ],
    });
    expect(res.body.accessToken).toBeUndefined();
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('a person without a verified phone is offered email only', async () => {
    const user = await prisma.user.create({
      data: {
        email: uniqueEmail('nophone'),
        name: 'Amina Noor',
        role: 'worker',
        passwordHash: (
          await prisma.user.findUniqueOrThrow({ where: { email: 'worker1@example.com' } })
        ).passwordHash,
      },
    });
    const res = await login(user.email!).expect(200);
    expect(res.body.options).toEqual([{ channel: 'email', to: 'no•••@example.com' }]);
    const sms = await send(res.body.challengeId, 'sms').expect(400);
    expect(sms.body.error.code).toBe('code_channel_unavailable');
    await prisma.user.delete({ where: { id: user.id } });
  });

  it('SMS: the right code logs in once; a wrong one says so', async () => {
    const first = await login(WORKER1_PHONE).expect(200);
    const sent = await send(first.body.challengeId, 'sms').expect(200);
    expect(sent.body).toMatchObject({
      channel: 'sms',
      to: '07•• ••• 004',
      expiresInSeconds: 300,
      resendInSeconds: 30,
    });
    expect(sent.body.mockCode).toMatch(/^\d{6}$/);
    expect(sent.body.demoCode).toBeUndefined(); // only in OTP_DEMO_MODE

    const bad = await enter(first.body.challengeId, wrongCode(sent.body.mockCode)).expect(400);
    expect(bad.body.error.code).toBe('login_code_wrong');

    const ok = await enter(first.body.challengeId, sent.body.mockCode).expect(200);
    expect(ok.body.user.email).toBe('worker1@example.com');
    expect(cookieNamed(ok, 'kf_refresh')).toBeTruthy();
    expect(cookieNamed(ok, 'kf_device')).toBeUndefined(); // not remembered
    await request(app).get('/api/me').set(auth(ok.body.accessToken)).expect(200);

    const again = await enter(first.body.challengeId, sent.body.mockCode).expect(400);
    expect(again.body.error.code).toBe('login_code_expired');
  });

  it('"Send again" waits 30 seconds', async () => {
    const first = await login('worker2@example.com').expect(200);
    await send(first.body.challengeId, 'email').expect(200);
    const soon = await send(first.body.challengeId, 'sms').expect(400);
    expect(soon.body.error.code).toBe('code_too_soon');
  });

  it('five wrong codes end the attempt', async () => {
    const first = await login('worker2@example.com').expect(200);
    const sent = await send(first.body.challengeId, 'email').expect(200);
    const wrong = wrongCode(sent.body.mockCode);
    for (let i = 0; i < 4; i++) await enter(first.body.challengeId, wrong).expect(400);
    const fifth = await enter(first.body.challengeId, wrong).expect(400);
    expect(fifth.body.error.code).toBe('login_code_expired');
    await enter(first.body.challengeId, sent.body.mockCode).expect(400);
  });

  it('the code is kept only as a hash, for 5 minutes', async () => {
    const first = await login('worker2@example.com').expect(200);
    const sent = await send(first.body.challengeId, 'email').expect(200);
    const key = `kf:account-code:${sha256(first.body.challengeId)}`;
    expect(await redis.exists(`kf:account-code:${first.body.challengeId}`)).toBe(0);
    expect(await redis.get(key)).not.toContain(sent.body.mockCode);
    expect(await redis.ttl(key)).toBeGreaterThan(290);
    expect(await redis.ttl(key)).toBeLessThanOrEqual(300);
  });

  it('demo mode also returns the code for the screen', async () => {
    env.OTP_DEMO_MODE = true;
    const first = await login('worker2@example.com').expect(200);
    const sent = await send(first.body.challengeId, 'email').expect(200);
    expect(sent.body.demoCode).toBe(sent.body.mockCode);
  });

  it('"Remember this phone or computer": no code next time, until "log out of all devices"', async () => {
    const first = await login('worker3@example.com').expect(200);
    const sent = await send(first.body.challengeId, 'email').expect(200);
    const ok = await enter(first.body.challengeId, sent.body.mockCode, true).expect(200);
    const device = cookieNamed(ok, 'kf_device');
    expect(device).toMatch(/HttpOnly/i);
    const deviceCookie = device!.split(';')[0]!;

    const next = await login('worker3@example.com', deviceCookie).expect(200);
    expect(next.body.accessToken).toBeTruthy();
    // The remembered device belongs to this person only.
    expect((await login('worker2@example.com', deviceCookie).expect(200)).body.codeRequired).toBe(
      true,
    );

    await request(app).post('/api/auth/logout-all').set(auth(next.body.accessToken)).expect(204);
    expect((await login('worker3@example.com', deviceCookie).expect(200)).body.codeRequired).toBe(
      true,
    );
  });

  it('sign-up: the account is created only after the emailed code', async () => {
    const email = uniqueEmail('signup');
    const start = await request(app)
      .post('/api/auth/register')
      .send({ acceptTerms: true, role: 'worker', name: 'Grace Achieng', email, password: PASSWORD })
      .expect(200);
    expect(start.body).toMatchObject({
      codeRequired: true,
      sent: { channel: 'email', to: 'si•••@example.com' },
    });
    expect(await prisma.user.findUnique({ where: { email } })).toBeNull();

    const code = start.body.sent.mockCode as string;
    const enterSignup = (c: string) =>
      request(app)
        .post('/api/auth/register/code')
        .send({ challengeId: start.body.challengeId, code: c, rememberDevice: true });
    expect((await enterSignup(wrongCode(code)).expect(400)).body.error.code).toBe(
      'login_code_wrong',
    );
    const done = await enterSignup(code).expect(201);
    expect(done.body.user).toMatchObject({ email, role: 'worker' });
    expect(cookieNamed(done, 'kf_device')).toBeTruthy();
    expect(await prisma.user.findUnique({ where: { email } })).not.toBeNull();
    await enterSignup(code).expect(400);
  });

  it('sign-up by SMS: a Kenyan number and consent; the email is confirmed later in the app', async () => {
    const email = uniqueEmail('smssignup');
    const phone = newPhone();
    const register = (extra: object) =>
      request(app)
        .post('/api/auth/register')
        .send({
          acceptTerms: true,
          role: 'worker',
          name: 'Juma Otieno',
          email,
          password: PASSWORD,
          ...extra,
        });
    const noConsent = await register({ channel: 'sms', phone: phone.typed }).expect(400);
    expect(noConsent.body.error.code).toBe('consent_required');
    const badNumber = await register({ channel: 'sms', phone: '12345', consentSms: true });
    expect(badNumber.body.error.code).toBe('phone_invalid');
    const taken = await register({ channel: 'sms', phone: '0700 000 004', consentSms: true });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('phone_taken');

    const start = await register({ channel: 'sms', phone: phone.typed, consentSms: true }).expect(
      200,
    );
    expect(start.body.sent).toMatchObject({ channel: 'sms', to: maskPhone(phone.e164) });
    const done = await request(app)
      .post('/api/auth/register/code')
      .send({ challengeId: start.body.challengeId, code: start.body.sent.mockCode })
      .expect(201);
    expect(done.body.user).toMatchObject({ phoneVerified: true, emailConfirmed: false });
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user).toMatchObject({
      phone: phone.e164,
      consentSmsWhatsapp: true,
      emailVerifiedAt: null,
    });

    // Log-in: the unconfirmed email gets no code while SMS works.
    const next = await login(email).expect(200);
    expect(next.body.options).toEqual([{ channel: 'sms', to: maskPhone(phone.e164) }]);

    // "Confirm your email" in the app.
    const token = done.body.accessToken as string;
    const sent = await request(app).post('/api/auth/email/send').set(auth(token)).expect(200);
    expect(sent.body.sent).toMatchObject({ channel: 'email', to: 'sm•••@example.com' });
    const confirmed = await request(app)
      .post('/api/auth/email/code')
      .set(auth(token))
      .send({ challengeId: sent.body.challengeId, code: sent.body.sent.mockCode })
      .expect(200);
    expect(confirmed.body.user.emailConfirmed).toBe(true);
    const again = await request(app).post('/api/auth/email/send').set(auth(token)).expect(400);
    expect(again.body.error.code).toBe('email_confirmed');
  });

  it('sign-up with a phone number only (no email); the email can be added later in Settings', async () => {
    const phone = newPhone();
    const register = (extra: object) =>
      request(app)
        .post('/api/auth/register')
        .send({
          acceptTerms: true,
          role: 'worker',
          name: 'Mzee Kamau',
          password: PASSWORD,
          ...extra,
        });
    // Without an email, the code must go by SMS.
    const noWay = await register({ channel: 'email' }).expect(400);
    expect(noWay.body.error.code).toBe('email_or_phone');

    const start = await register({ channel: 'sms', phone: phone.typed, consentSms: true }).expect(
      200,
    );
    const done = await request(app)
      .post('/api/auth/register/code')
      .send({ challengeId: start.body.challengeId, code: start.body.sent.mockCode })
      .expect(201);
    expect(done.body.user).toMatchObject({
      email: null,
      phoneVerified: true,
      emailConfirmed: false,
    });
    const user = await prisma.user.findFirstOrThrow({ where: { phone: phone.e164 } });
    expect(user.email).toBeNull();

    // Log-in with the phone number: the code can only go by SMS.
    const next = await login(phone.typed).expect(200);
    expect(next.body.options).toEqual([{ channel: 'sms', to: maskPhone(phone.e164) }]);

    // Forgot password: the link goes by SMS to the confirmed number.
    await request(app)
      .post('/api/auth/forgot-password')
      .send({ identifier: phone.typed })
      .expect(200);
    expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);

    // Settings: "Add your email". Someone else's address is refused; a new one is confirmed by
    // a code sent there, and only then saved on the account.
    const token = done.body.accessToken as string;
    const taken = await request(app)
      .post('/api/auth/email/send')
      .set(auth(token))
      .send({ email: 'worker2@example.com' })
      .expect(409);
    expect(taken.body.error.code).toBe('email_taken');
    const none = await request(app).post('/api/auth/email/send').set(auth(token)).expect(400);
    expect(none.body.error.code).toBe('email_missing');
    const address = uniqueEmail('addedlater');
    const sent = await request(app)
      .post('/api/auth/email/send')
      .set(auth(token))
      .send({ email: address })
      .expect(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).email).toBeNull();
    const confirmed = await request(app)
      .post('/api/auth/email/code')
      .set(auth(token))
      .send({ challengeId: sent.body.challengeId, code: sent.body.sent.mockCode })
      .expect(200);
    expect(confirmed.body.user).toMatchObject({ email: address, emailConfirmed: true });
    // From now on the email works for log-in too.
    await login(address).expect(200);
  });

  it('sign-up: SMS chosen, then "send it by email instead" confirms the email, not the phone', async () => {
    const email = uniqueEmail('switch');
    const phone = newPhone();
    const start = await request(app)
      .post('/api/auth/register')
      .send({
        acceptTerms: true,
        role: 'business',
        name: 'Faith Wambui',
        email,
        password: PASSWORD,
        channel: 'sms',
        phone: phone.typed,
        consentSms: true,
      })
      .expect(200);
    // Waiting 30 seconds is the page's job; here the wait is skipped.
    const key = `kf:account-code:${sha256(start.body.challengeId)}`;
    const saved = JSON.parse((await redis.get(key))!) as { lastSentAt: number };
    await redis.set(key, JSON.stringify({ ...saved, lastSentAt: 0 }), 'KEEPTTL');
    const byEmail = await request(app)
      .post('/api/auth/register/resend')
      .send({ challengeId: start.body.challengeId, channel: 'email' })
      .expect(200);
    expect(byEmail.body.channel).toBe('email');
    const done = await request(app)
      .post('/api/auth/register/code')
      .send({ challengeId: start.body.challengeId, code: byEmail.body.mockCode })
      .expect(201);
    expect(done.body.user).toMatchObject({ emailConfirmed: true, phoneVerified: false });
    expect((await prisma.user.findUniqueOrThrow({ where: { email } })).phone).toBeNull();
  });

  it('sign-up: an email that is already used never gets a code', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        acceptTerms: true,
        role: 'worker',
        name: 'Someone',
        email: 'worker1@example.com',
        password: PASSWORD,
      })
      .expect(409);
    expect(res.body.error.code).toBe('email_taken');
  });
});

describe('SHARED_PHONES (presentation: few SIM cards)', () => {
  afterEach(() => {
    env.SHARED_PHONES = false;
    env.ACCOUNT_CODES = false;
  });

  it('lets a second account use a number; log-in by phone finds the one whose password matches', async () => {
    env.SHARED_PHONES = true;
    env.ACCOUNT_CODES = true; // sign-up by SMS code

    const phone = newPhone();
    const signUp = async (name: string, password: string) => {
      const start = await request(app)
        .post('/api/auth/register')
        .send({
          acceptTerms: true,
          role: 'worker',
          name,
          password,
          channel: 'sms',
          phone: phone.typed,
          consentSms: true,
        })
        .expect(200);
      await request(app)
        .post('/api/auth/register/code')
        .send({ challengeId: start.body.challengeId, code: start.body.sent.mockCode })
        .expect(201);
    };
    await signUp('Amina Wairimu', 'first-demo-pass-1');
    await signUp('Brian Kiprop', 'second-demo-pass-2');
    expect(await prisma.user.count({ where: { phone: phone.e164 } })).toBe(2);
    env.ACCOUNT_CODES = false; // log-in straight after the password

    const logIn = (password: string) =>
      request(app).post('/api/auth/login').send({ identifier: phone.typed, password });
    expect((await logIn('first-demo-pass-1').expect(200)).body.user.name).toBe('Amina Wairimu');
    expect((await logIn('second-demo-pass-2').expect(200)).body.user.name).toBe('Brian Kiprop');
    expect((await logIn('neither-of-them-9').expect(401)).body.error.code).toBe(
      'wrong_credentials',
    );

    // Switched off again: the number counts as taken.
    env.SHARED_PHONES = false;
    const taken = await request(app)
      .post('/api/auth/register')
      .send({
        acceptTerms: true,
        role: 'worker',
        name: 'Third Person',
        password: PASSWORD,
        channel: 'sms',
        phone: phone.typed,
        consentSms: true,
      })
      .expect(409);
    expect(taken.body.error.code).toBe('phone_taken');
  });
});

describe('production', () => {
  it('refuses to start with demo codes switched on', () => {
    const result = validateEnv({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      REDIS_URL: 'redis://localhost:6379',
      JWT_ACCESS_SECRET: 'Qm9vdHN0cmFwLXRlc3Qtc2VjcmV0LWZvci1rYXppZm9yY2UtMjAyNg',
      OTP_DEMO_MODE: 'true',
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain('OTP_DEMO_MODE');
  });

  it('asks for codes by default', () => {
    const result = validateEnv({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      REDIS_URL: 'redis://localhost:6379',
      JWT_ACCESS_SECRET: 'Qm9vdHN0cmFwLXRlc3Qtc2VjcmV0LWZvci1rYXppZm9yY2UtMjAyNg',
    });
    expect(result.success && result.data.ACCOUNT_CODES).toBe(true);
  });
});

describe('where log-in codes go (CODE_SMS, ADR 0024)', () => {
  const user = {
    phone: '+254700000001',
    phoneVerified: true,
    smsOptedOutAt: null,
    email: 'amina@example.com',
    emailVerifiedAt: new Date(),
  };

  it('offers SMS and email when the person may choose', () => {
    expect(loginContact(user, 'choice')).toEqual({
      phone: '+254700000001',
      email: 'amina@example.com',
    });
  });

  it('sends by email only when a confirmed email exists and SMS is kept for others', () => {
    expect(loginContact(user, 'when-no-email')).toEqual({
      phone: undefined,
      email: 'amina@example.com',
    });
  });

  it('still uses SMS for an account without a confirmed email', () => {
    expect(loginContact({ ...user, emailVerifiedAt: null }, 'when-no-email')).toEqual({
      phone: '+254700000001',
      email: undefined,
    });
  });
});

describe('account emails through Gmail (ACCOUNT_EMAIL, ADR 0024)', () => {
  it('needs the Gmail address and app password', () => {
    const base = {
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://u:p@localhost:5432/kf',
      REDIS_URL: 'redis://localhost:6379',
      JWT_ACCESS_SECRET: 'Qm9vdHN0cmFwLXRlc3Qtc2VjcmV0LWZvci1rYXppZm9yY2UtMjAyNg',
      ACCOUNT_EMAIL: 'gmail',
    };
    const without = validateEnv(base);
    expect(without.success).toBe(false);
    expect(JSON.stringify(without.error?.issues)).toContain('GMAIL_USER');
    expect(
      validateEnv({ ...base, GMAIL_USER: 'kf@gmail.com', GMAIL_APP_PASSWORD: 'abcdabcdabcdabcd' })
        .success,
    ).toBe(true);
  });
});
