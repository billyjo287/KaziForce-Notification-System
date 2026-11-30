// Accounts: register, log in, stay logged in (refresh), log out, log out everywhere, and reset a
// forgotten password (PRD FR-1). Log-in on a new device and sign-up are confirmed with a 6-digit
// code (accountCodes.ts, ADR 0013).
//
// Login token (JWT, 15 min) goes to the page's memory. The refresh token (30 days) lives in an
// httpOnly cookie that page scripts cannot read, is stored only as a hash, and is replaced on
// every use. If an already-replaced token is used again, it was probably stolen: every session
// of that user is ended.
import bcrypt from 'bcrypt';
import {
  Router,
  type CookieOptions,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import type { User } from '../../generated/prisma/client.js';
import { badRequest, conflict, forbidden, unauthorized } from '../../lib/httpError.js';
import { prisma } from '../../lib/prisma.js';
import type { RateLimiters } from '../../lib/rateLimits.js';
import { sendEmail } from '../../lib/mailer.js';
import { sendSms } from '../../lib/sms.js';
import { redis } from '../../lib/redis.js';
import { randomToken, sha256, signAccessToken } from '../../lib/tokens.js';
import { parse } from '../../lib/validate.js';
import { currentUser, requireAuth } from '../../middleware/auth.js';
import { publish } from '../../realtime/bus.js';
import { DEFAULT_QUIET_HOURS, PRESETS } from '../me/presets.js';
import { serializeUser, userWithProfile } from '../me/serializeUser.js';
import {
  checkCode,
  codeOptions,
  loginContact,
  createChallenge,
  findAccount,
  findAccounts,
  phoneTaken,
  forgetDevices,
  isTrustedDevice,
  parseIdentifier,
  sendCode,
  trustDevice,
} from './accountCodes.js';
import { describeDevice, newLoginEmail, passwordResetEmail, passwordResetSms } from './emails.js';
import { oauthRoutes } from './oauth.js';

const COOKIE = 'kf_refresh';
const DAY_MS = 24 * 60 * 60 * 1000;
/** Two tabs refreshing at the same moment must not look like token theft. */
const ROTATION_GRACE_MS = 30 * 1000;
const RESET_LINK_MS = 60 * 60 * 1000;
// Compared against when the email is unknown, so "no such user" takes as long as "wrong password".
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

const cookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/api/auth',
  maxAge: env.REFRESH_TOKEN_DAYS * DAY_MS,
});

const email = z
  .email()
  .max(254)
  .transform((v) => v.trim().toLowerCase());
const password = z.string().min(8, 'Use at least 8 characters').max(128);

const registerSchema = z.object({
  role: z.enum(['worker', 'business']), // admins come from the seed script only
  name: z.string().trim().min(2).max(80),
  // Optional with an SMS sign-up: many people (often older ones) have a phone but no email.
  // They can add an email later in Settings.
  email: email.optional(),
  password,
  language: z.enum(['en', 'sw']).default('en'),
  // Where the sign-up code goes (ADR 0015). SMS: to this phone number, with consent.
  channel: z.enum(['email', 'sms']).default('email'),
  phone: z.string().trim().max(30).optional(),
  consentSms: z.boolean().optional(),
  // The "I agree to the Terms of Service and Privacy Policy" box: required to make an account.
  acceptTerms: z.boolean().optional(),
});
// "identifier" is an email or a phone number; older pages (and the tests) send "email".
const loginSchema = z
  .object({
    identifier: z.string().trim().min(1).max(254).optional(),
    email: z.string().trim().min(1).max(254).optional(),
    password: z.string().min(1).max(128),
  })
  .refine((v) => v.identifier ?? v.email, { path: ['identifier'], message: 'Required' });
const identifierSchema = z.object({ identifier: z.string().trim().min(1).max(254) });
const challengeSchema = z.object({ challengeId: z.string().min(10).max(200) });
const codeSchema = challengeSchema.extend({
  code: z.string().regex(/^\d{6}$/, 'Enter the 6 digits'),
  rememberDevice: z.boolean().default(false),
});
const channelSchema = z.enum(['sms', 'email']);
// "Email or phone number": people who signed up with a phone get the reset link by SMS.
const forgotSchema = z
  .object({
    email: z.string().trim().max(254).optional(),
    identifier: z.string().trim().max(254).optional(),
  })
  .refine((v) => v.identifier ?? v.email, { path: ['identifier'], message: 'Required' });
const resetSchema = z.object({ token: z.string().min(20).max(200), password });

/** Cookie-based endpoints need this header; other websites cannot add it (CSRF protection). */
function requireAppHeader(req: Request, _res: Response, next: NextFunction) {
  if (req.get('x-requested-with') !== 'KaziForce')
    throw forbidden('missing_header', 'Bad request.');
  next();
}

async function startSession(res: Response, user: Pick<User, 'id'>, userAgent: string | undefined) {
  const token = randomToken();
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: sha256(token),
      userAgent: userAgent?.slice(0, 500),
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_DAYS * DAY_MS),
    },
  });
  res.cookie(COOKIE, token, cookieOptions());
  return session;
}

async function loggedInResponse(res: Response, userId: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: userWithProfile,
  });
  res.json({ accessToken: signAccessToken(user), user: serializeUser(user) });
}

function endAllSessions(userId: string) {
  return prisma.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export function authRoutes(limits: RateLimiters) {
  const router = Router();
  // "Continue with Google / GitHub" (oauth.ts): same session cookie as a password log-in.
  router.use('/oauth', oauthRoutes(limits, startSession));

  router.post('/register', limits.login, async (req, res) => {
    const input = parse(registerSchema, req.body);
    if (input.acceptTerms !== true) {
      throw badRequest(
        'terms_required',
        'Please agree to the Terms of Service and Privacy Policy to create an account.',
      );
    }
    if (!input.email && input.channel !== 'sms') {
      throw badRequest(
        'email_or_phone',
        'Give an email address, or sign up with your phone number.',
      );
    }
    if (input.email && (await prisma.user.findUnique({ where: { email: input.email } }))) {
      throw conflict('email_taken', 'An account with this email already exists.');
    }
    // Without an email the phone number is the account, so it is checked even without codes.
    const phone =
      (env.ACCOUNT_CODES || !input.email) && input.channel === 'sms'
        ? await signupPhone(input)
        : undefined;
    // From here on only the hash: the typed password is never kept, not even in Redis.
    const details = {
      role: input.role,
      name: input.name,
      email: input.email,
      language: input.language,
      passwordHash: await bcrypt.hash(input.password, 12),
      termsAcceptedAt: new Date().toISOString(),
    };

    if (env.ACCOUNT_CODES) {
      // The account is created only once the emailed code is right (no half-made accounts, and
      // nobody can take someone else's email address).
      const challengeId = await createChallenge({
        purpose: 'signup',
        signup: { ...details, ...(phone && { consentSms: true }) },
        name: input.name,
        language: input.language,
        email: input.email,
        phone,
      });
      const sent = await sendCode(challengeId, 'signup', input.channel);
      res.json({ codeRequired: true, challengeId, sent });
      return;
    }
    await createAccount(
      req,
      res,
      details,
      false,
      // Codes switched off (automated tests only): a phone-only account keeps its number,
      // unconfirmed.
      phone ? { phone, consent: true, unconfirmed: true } : undefined,
    );
  });

  // "Send a new code" (the same way) and "Send it by email / SMS instead".
  router.post('/register/resend', limits.codeSend, async (req, res) => {
    const input = parse(challengeSchema.extend({ channel: channelSchema.optional() }), req.body);
    res.json(await sendCode(input.challengeId, 'signup', input.channel));
  });

  router.post('/register/code', limits.lookup, async (req, res) => {
    const input = parse(codeSchema, req.body);
    const challenge = await checkCode(input.challengeId, 'signup', input.code);
    if (!challenge.signup) throw badRequest('login_code_expired', 'Start again.');
    if (
      challenge.signup.email &&
      (await prisma.user.findUnique({ where: { email: challenge.signup.email } }))
    ) {
      throw conflict('email_taken', 'An account with this email already exists.');
    }
    // The code came by SMS: the phone is confirmed, the email not yet (confirmed later in the app).
    const smsPhone = challenge.channel === 'sms' ? challenge.phone : undefined;
    if (smsPhone && (await phoneTaken(smsPhone))) {
      throw conflict('phone_taken', 'This number is already used by another account.');
    }
    await createAccount(
      req,
      res,
      challenge.signup,
      input.rememberDevice,
      smsPhone ? { phone: smsPhone, consent: !!challenge.signup.consentSms } : undefined,
    );
  });

  /** SMS sign-up: a Kenyan mobile number, not used by another account, and consent. */
  async function signupPhone(input: { phone?: string; consentSms?: boolean }) {
    const parsed = parseIdentifier(input.phone ?? '');
    if (parsed?.kind !== 'phone') {
      throw badRequest('phone_invalid', 'Use a Kenyan mobile number, for example 0712 345 678.');
    }
    if (input.consentSms !== true) {
      throw badRequest('consent_required', 'Please agree to receive messages.');
    }
    if (await phoneTaken(parsed.phone)) {
      throw conflict('phone_taken', 'This number is already used by another account.');
    }
    return parsed.phone;
  }

  /** Creates the account with the recommended settings and logs it in (201). */
  async function createAccount(
    req: Request,
    res: Response,
    input: {
      role: 'worker' | 'business';
      name: string;
      /** Missing for a phone-only sign-up. */
      email?: string;
      passwordHash: string;
      language: 'en' | 'sw';
      /** When the Terms and Privacy box was ticked (ISO text: it may have waited in Redis). */
      termsAcceptedAt?: string;
    },
    rememberDevice = false,
    /** Signed up with an SMS code: the confirmed phone and the consent given with it. */
    bySms?: { phone: string; consent: boolean; unconfirmed?: boolean },
  ) {
    const now = new Date();
    const user = await prisma.user.create({
      data: {
        role: input.role,
        name: input.name,
        email: input.email ?? null,
        ...(!input.email && { emailVerifiedAt: null }),
        ...(bySms && {
          emailVerifiedAt: null,
          phone: bySms.phone,
          phoneVerified: !bySms.unconfirmed,
          consentSmsWhatsapp: bySms.consent,
          consentAt: bySms.consent ? now : null,
        }),
        language: input.language,
        passwordHash: input.passwordHash,
        termsAcceptedAt: input.termsAcceptedAt ? new Date(input.termsAcceptedAt) : now,
        lastLoginAt: new Date(),
        preference: {
          create: {
            preset: 'recommended',
            channelSettings: PRESETS.recommended.channelSettings,
            dailySummary: PRESETS.recommended.dailySummary,
            quietHours: DEFAULT_QUIET_HOURS,
          },
        },
      },
    });
    await startSession(res, user, req.get('user-agent'));
    if (rememberDevice) await trustDevice(req, res, user.id);
    res.status(201);
    await loggedInResponse(res, user.id);
    return user;
  }

  // "Email or phone number" first: is there an account? The page then asks for the password, or
  // offers to create one. Like sign-up, this tells whether an address is registered, never whose
  // it is; it has its own rate limit.
  router.post('/check', limits.lookup, async (req, res) => {
    const { identifier } = parse(identifierSchema, req.body);
    const parsed = parseIdentifier(identifier);
    if (!parsed) throw badRequest('identifier_invalid', 'Type an email address or a phone number.');
    const user = await findAccount(parsed);
    res.json({ exists: !!user, kind: parsed.kind });
  });

  router.post('/login', limits.login, limits.account, async (req, res) => {
    const input = parse(loginSchema, req.body);
    const identifier = parseIdentifier(input.identifier ?? input.email ?? '');
    // Usually one account; with SHARED_PHONES, the one on this number whose password matches.
    const accounts = identifier ? await findAccounts(identifier) : [];
    let user: (typeof accounts)[number] | null = null;
    for (const account of accounts) {
      if (await bcrypt.compare(input.password, account.passwordHash)) {
        user = account;
        break;
      }
    }
    if (accounts.length === 0) await bcrypt.compare(input.password, DUMMY_HASH); // same timing
    if (!user) {
      throw unauthorized('wrong_credentials', 'The email or password is not right.');
    }
    if (user.status === 'suspended') {
      throw forbidden('account_suspended', 'This account has been suspended.');
    }

    // A new phone or computer: the password was right, now a code by SMS or email.
    if (env.ACCOUNT_CODES && !(await isTrustedDevice(req, user.id))) {
      const contact = loginContact(user);
      const challengeId = await createChallenge({
        purpose: 'login',
        userId: user.id,
        name: user.name,
        language: user.language,
        ...contact,
      });
      res.json({
        codeRequired: true,
        challengeId,
        firstName: user.name.split(' ')[0],
        options: codeOptions(contact),
      });
      return;
    }
    await finishLogin(req, res, user);
  });

  // "Where should we send your code?": SMS or email (also "Send again" and "Use email instead").
  router.post('/login/send', limits.codeSend, async (req, res) => {
    const input = parse(challengeSchema.extend({ channel: channelSchema }), req.body);
    res.json(await sendCode(input.challengeId, 'login', input.channel));
  });

  router.post('/login/code', limits.lookup, async (req, res) => {
    const input = parse(codeSchema, req.body);
    const challenge = await checkCode(input.challengeId, 'login', input.code);
    const user = challenge.userId
      ? await prisma.user.findUnique({ where: { id: challenge.userId } })
      : null;
    if (!user) throw unauthorized();
    if (user.status === 'suspended') {
      throw forbidden('account_suspended', 'This account has been suspended.');
    }
    if (input.rememberDevice) await trustDevice(req, res, user.id);
    await finishLogin(req, res, user);
  });

  /** The end of a successful log-in: session cookie, new-device email, the user's details. */
  async function finishLogin(req: Request, res: Response, user: User) {
    const userAgent = req.get('user-agent');
    const seenDevice = await prisma.session.findFirst({
      where: { userId: user.id, userAgent: userAgent?.slice(0, 500) ?? null },
    });
    await startSession(res, user, userAgent);
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

    if (!seenDevice && user.email && user.emailVerifiedAt) {
      const settings = `${env.PUBLIC_APP_URL}/${user.role === 'business' ? 'employer' : user.role}/settings`;
      sendEmail({
        to: user.email,
        ...newLoginEmail(user.name, describeDevice(userAgent), new Date(), settings, user.language),
      });
    }
    await loggedInResponse(res, user.id);
  }

  router.post('/refresh', requireAppHeader, async (req, res) => {
    const token: unknown = req.cookies?.[COOKIE];
    if (typeof token !== 'string') throw unauthorized();

    const session = await prisma.session.findUnique({
      where: { tokenHash: sha256(token) },
      include: { user: true },
    });
    if (!session) {
      res.clearCookie(COOKIE, { path: '/api/auth' });
      throw unauthorized();
    }

    if (session.revokedAt) {
      const recentlyRotated =
        session.replacedById && Date.now() - session.revokedAt.getTime() < ROTATION_GRACE_MS;
      if (recentlyRotated && session.user.status === 'active') {
        // Another tab just refreshed with this token: fine, the browser already has the new cookie.
        return loggedInResponse(res, session.userId);
      }
      if (session.replacedById) await endAllSessions(session.userId); // reused: probably stolen
      res.clearCookie(COOKIE, { path: '/api/auth' });
      throw unauthorized();
    }

    if (session.expiresAt < new Date()) {
      res.clearCookie(COOKIE, { path: '/api/auth' });
      throw unauthorized();
    }
    if (session.user.status === 'suspended') {
      await endAllSessions(session.userId);
      res.clearCookie(COOKIE, { path: '/api/auth' });
      throw forbidden('account_suspended', 'This account has been suspended.');
    }

    const next = await startSession(res, session.user, req.get('user-agent'));
    await prisma.session.update({
      where: { id: session.id },
      data: { revokedAt: new Date(), replacedById: next.id },
    });
    await loggedInResponse(res, session.userId);
  });

  router.post('/logout', requireAppHeader, async (req, res) => {
    const token: unknown = req.cookies?.[COOKIE];
    if (typeof token === 'string') {
      await prisma.session.updateMany({
        where: { tokenHash: sha256(token), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    res.clearCookie(COOKIE, { path: '/api/auth' });
    res.status(204).end();
  });

  // "Confirm your email" (after an SMS sign-up) and "Add or change your email" (Settings). A
  // code goes to the address; only once it is typed does the address become the account's,
  // so nobody can claim someone else's email. Then emails (alerts, daily summary, password
  // reset) can be sent there.
  router.post('/email/send', requireAuth, limits.codeSend, async (req, res) => {
    const me = currentUser(req);
    const { email: typed } = parse(z.object({ email: email.optional() }), req.body ?? {});
    const user = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
    const target = typed ?? user.email;
    if (!target) throw badRequest('email_missing', 'Type your email address.');
    if (target === user.email && user.emailVerifiedAt) {
      throw badRequest('email_confirmed', 'Your email is already confirmed.');
    }
    if (target !== user.email && (await prisma.user.findUnique({ where: { email: target } }))) {
      throw conflict('email_taken', 'An account with this email already exists.');
    }
    const challengeId = await createChallenge({
      purpose: 'email',
      userId: user.id,
      name: user.name,
      language: user.language,
      email: target,
    });
    res.json({ challengeId, sent: await sendCode(challengeId, 'email', 'email') });
  });

  router.post('/email/resend', requireAuth, limits.codeSend, async (req, res) => {
    const { challengeId } = parse(challengeSchema, req.body);
    res.json(await sendCode(challengeId, 'email', 'email'));
  });

  router.post('/email/code', requireAuth, limits.lookup, async (req, res) => {
    const me = currentUser(req);
    const input = parse(codeSchema, req.body);
    const challenge = await checkCode(input.challengeId, 'email', input.code);
    if (challenge.userId !== me.id || !challenge.email) throw unauthorized();
    const owner = await prisma.user.findUnique({ where: { email: challenge.email } });
    if (owner && owner.id !== me.id) {
      throw conflict('email_taken', 'An account with this email already exists.');
    }
    await prisma.user.update({
      where: { id: me.id },
      data: { email: challenge.email, emailVerifiedAt: new Date() },
    });
    await loggedInResponse(res, me.id);
  });

  router.post('/logout-all', requireAuth, async (req, res) => {
    const me = currentUser(req);
    await endAllSessions(me.id);
    await forgetDevices(me.id);
    // Other devices lose their live connection at once (this tab is logging out anyway).
    await publish(redis, { kind: 'disconnect', userId: me.id }).catch(() => {});
    res.clearCookie(COOKIE, { path: '/api/auth' });
    res.status(204).end();
  });

  router.post('/forgot-password', limits.passwordReset, limits.account, async (req, res) => {
    const input = parse(forgotSchema, req.body);
    const who = parseIdentifier(input.identifier ?? input.email ?? '');
    const user = who ? await findAccount(who) : null;
    // By email: never to an address that was not confirmed (a typo, someone else's inbox).
    // By phone: only to a confirmed number, as an SMS.
    const byPhone = who?.kind === 'phone';
    if (
      user &&
      user.status === 'active' &&
      (byPhone ? user.phoneVerified && !user.smsOptedOutAt : user.email && user.emailVerifiedAt)
    ) {
      const token = randomToken();
      await prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: sha256(token),
          expiresAt: new Date(Date.now() + RESET_LINK_MS),
        },
      });
      const link = `${env.PUBLIC_APP_URL}/reset-password?token=${token}`;
      if (byPhone) {
        sendSms(user.phone!, passwordResetSms(link, user.language));
      } else {
        sendEmail({ to: user.email!, ...passwordResetEmail(user.name, link, user.language) });
      }
    }
    // Same answer whether or not the account exists, so emails cannot be discovered this way.
    res.json({ ok: true });
  });

  router.post('/reset-password', limits.passwordReset, async (req, res) => {
    const input = parse(resetSchema, req.body);
    const reset = await prisma.passwordResetToken.findUnique({
      where: { tokenHash: sha256(input.token) },
    });
    if (!reset || reset.usedAt || reset.expiresAt < new Date()) {
      throw badRequest('reset_link_invalid', 'This link has expired or was already used.');
    }
    const passwordHash = await bcrypt.hash(input.password, 12);
    await prisma.$transaction([
      prisma.user.update({ where: { id: reset.userId }, data: { passwordHash } }),
      prisma.passwordResetToken.update({ where: { id: reset.id }, data: { usedAt: new Date() } }),
      // A new password logs every device out.
      prisma.session.updateMany({
        where: { userId: reset.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
      prisma.trustedDevice.deleteMany({ where: { userId: reset.userId } }),
    ]);
    res.json({ ok: true });
  });

  return router;
}
