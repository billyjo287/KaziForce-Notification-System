// Reads and checks environment variables once at start-up.
// If something is missing or wrong, the server stops with a clear message instead of failing later.
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  FRONTEND_ORIGIN: z.url().default('http://localhost:5173'),
  PUBLIC_APP_URL: z.url().default('http://localhost:5173'),
  APP_TIMEZONE: z.string().default('Africa/Nairobi'),
  DATABASE_URL: z.url(),
  // Database connections each process may open at once (Prisma's pool). The worker needs more
  // than the default 10 at high load; keep the total under your database's connection limit.
  // Proxies in front of the API: 1 (Caddy on the server); 2 when Vercel forwards /api to it.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  // BullMQ idle polling (docs/DEPLOYMENT.md section 8). BullMQ's defaults are 5 and 30.
  QUEUE_DRAIN_DELAY_SECONDS: z.coerce.number().int().min(1).max(300).default(30),
  QUEUE_STALLED_CHECK_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
  DATABASE_POOL_MAX: z.coerce.number().int().min(2).max(100).default(10),
  REDIS_URL: z.url(),
  // Name prefix for the queues and live-update channel in Redis, so tests never mix with dev.
  QUEUE_PREFIX: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .default('kf'),
  ML_SERVICE_URL: z.url().default('http://localhost:8000'),
  ML_TIMEOUT_MS: z.coerce.number().int().positive().default(500),
  CHANNEL_MODE: z.enum(['mock', 'sandbox', 'live']).default('mock'),
  JWT_ACCESS_SECRET: z.string().min(32, 'Use at least 32 characters'),
  ACCESS_TOKEN_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
  REFRESH_TOKEN_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  // Log-in / sign-up attempts per 15 minutes per network address.
  LOGIN_RATE_LIMIT: z.coerce.number().int().min(1).default(10),
  STATUS_UNDO_SECONDS: z.coerce.number().int().min(0).max(120).default(15),
  // A 6-digit code confirms who it is: after the password on a new phone or computer (by SMS or
  // email, the person chooses) and at sign-up (by email). "false" only for automated tests.
  ACCOUNT_CODES: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  // Presentation only: every code (log-in, sign-up, phone) is ALSO SHOWN ON SCREEN, so a demo
  // works without opening the inbox. Never allowed in production.
  OTP_DEMO_MODE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // Where account emails (6-digit codes, password resets, new-log-in alerts) go (ADR 0024):
  // "channel" = the same way as email alerts (EMAIL_PROVIDER, CHANNEL_MODE, MOCK_CHANNELS);
  // "gmail" = always for real through the Gmail account (GMAIL_USER), even when the alert
  // channels are in mock mode, so codes reach people while alerts cost no credit.
  ACCOUNT_EMAIL: z.enum(['channel', 'gmail']).default('channel'),
  // SMS codes cost credit (ADR 0024). "choice" = the person picks SMS or email;
  // "when-no-email" = email whenever the account has a confirmed email, SMS only without one.
  CODE_SMS: z.enum(['choice', 'when-no-email']).default('choice'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  EMAIL_FROM: z.string().default('KaziForce <alerts@kaziforce.local>'),

  // ---- Browser pop-ups (Web Push, ADR 0017) ----
  // A key pair that proves pop-ups come from this server. Make one with
  // `npm run push:keys -w backend`. Empty = pop-ups switched off (the switch is hidden). Pop-ups
  // go through the browser makers' free push services, so they work in every CHANNEL_MODE.
  VAPID_PUBLIC_KEY: z.string().default(''),
  VAPID_PRIVATE_KEY: z.string().default(''),
  // Who to contact about this server's pop-ups (required by the push services).
  VAPID_SUBJECT: z.string().default('mailto:alerts@kaziforce.local'),

  // ---- Channels (Phase 5) ----
  // Where this API is reachable from the internet: tracked links (/o/...) and provider webhooks.
  PUBLIC_API_URL: z.url().default('http://localhost:4000'),
  // Urgent alerts not opened within this many minutes go to the next channel (or half the time
  // left before the job deadline, if that is shorter).
  ESCALATION_WINDOW_MINUTES: z.coerce.number().positive().max(120).default(10),
  // First wait before retrying a failed send; doubles each time (2 s, 4 s).
  CHANNEL_RETRY_DELAY_MS: z.coerce.number().int().min(0).default(2000),
  // Mock mode only: channels that pretend to fail, to try the safety net ("whatsapp,sms").
  MOCK_FAIL_CHANNELS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean),
    ),
  // Channels kept in mock mode (log only) while the others use CHANNEL_MODE, e.g. "whatsapp" when
  // there is no WhatsApp provider account yet: SMS and email go out for real, WhatsApp is only
  // logged, and its keys are not needed.
  MOCK_CHANNELS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.enum(['whatsapp', 'sms', 'email']))),
  // Channels switched off completely: never chosen, for anyone, so alerts go to the next channel
  // in each person's order. E.g. "whatsapp" while there is no WhatsApp account, so urgent alerts
  // go straight to SMS instead of to a WhatsApp message that is only logged.
  // Presentation only: several accounts may use the same phone number (few SIM cards for the
  // demo). Log-in by phone then finds the account whose password matches. Off = one per number.
  // Presentation only: SMS kept in mock mode (MOCK_CHANNELS=sms) are also kept for 24 hours in
  // the admin page "Test SMS", clearly marked as not sent to a real phone. For when the network
  // refuses the shared sender (Safaricom: UserInBlacklist) and no sender name is registered yet.
  SMS_TEST_INBOX: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SHARED_PHONES: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  OFF_CHANNELS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.enum(['whatsapp', 'sms', 'email']))),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  // e.g. whatsapp:+14155238886 (the Twilio sandbox number) or your approved WhatsApp sender
  TWILIO_WHATSAPP_FROM: z.string().optional(),
  // Approved WhatsApp templates (Content SIDs, "HX..."); see docs/twilio-whatsapp-templates.md
  TWILIO_TEMPLATE_ALERT_EN: z.string().optional(),
  TWILIO_TEMPLATE_ALERT_SW: z.string().optional(),
  AFRICASTALKING_USERNAME: z.string().default('sandbox'),
  AFRICASTALKING_API_KEY: z.string().optional(),
  AFRICASTALKING_SENDER_ID: z.string().optional(),
  // Secret part of the delivery-report address given to Africa's Talking (it signs nothing).
  AFRICASTALKING_WEBHOOK_SECRET: z.string().optional(),
  // ---- "Continue with Google / GitHub" (ADR 0022). Empty = that button is hidden. ----
  // Google Cloud console > APIs & Services > Credentials > OAuth client ID (Web application);
  // GitHub > Settings > Developer settings > OAuth Apps. Callback address for both:
  // <OAUTH_CALLBACK_BASE>/api/auth/oauth/<google|github>/callback
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  // The address the browser comes back to. Defaults to PUBLIC_API_URL; behind Vercel use the
  // website's own address (it forwards /api), so the login cookie belongs to the website.
  OAUTH_CALLBACK_BASE: z.url().optional(),
  EMAIL_PROVIDER: z.enum(['resend', 'sendgrid', 'gmail']).default('resend'),
  // EMAIL_PROVIDER=gmail: a Gmail address with 2-Step Verification and an app password
  // (myaccount.google.com/apppasswords). Free, about 500 emails a day, no domain needed.
  GMAIL_USER: z.string().optional(),
  GMAIL_APP_PASSWORD: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  SENDGRID_API_KEY: z.string().optional(),
});

/** Outside mock mode every provider needs its keys: say which are missing, all at once. */
const withProviderKeys = envSchema.superRefine((v, ctx) => {
  // Production must never run with the example secret from .env.example (anyone could forge a
  // login token with it).
  if (v.NODE_ENV === 'production' && /change-me/i.test(v.JWT_ACCESS_SECRET)) {
    ctx.addIssue({
      code: 'custom',
      path: ['JWT_ACCESS_SECRET'],
      message: 'Set a new random secret for production (see .env.example)',
    });
  }
  // A code shown on screen protects nothing: demo mode is for presentations on this computer.
  if (v.NODE_ENV === 'production' && v.OTP_DEMO_MODE) {
    ctx.addIssue({
      code: 'custom',
      path: ['OTP_DEMO_MODE'],
      message: 'Demo codes are shown on screen: turn OTP_DEMO_MODE off in production',
    });
  }
  if (v.ACCOUNT_EMAIL === 'gmail') {
    for (const key of ['GMAIL_USER', 'GMAIL_APP_PASSWORD'] as const) {
      if (!v[key]) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'Needed when ACCOUNT_EMAIL is gmail',
        });
      }
    }
  }
  if (v.CHANNEL_MODE === 'mock') return;
  // A channel kept in mock mode (MOCK_CHANNELS) needs no provider keys.
  const live = (channel: 'whatsapp' | 'sms' | 'email') =>
    !v.MOCK_CHANNELS.includes(channel) && !v.OFF_CHANNELS.includes(channel);
  const required: (keyof typeof v)[] = [
    ...(live('whatsapp')
      ? (['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_WHATSAPP_FROM'] as const)
      : []),
    ...(live('sms') ? (['AFRICASTALKING_API_KEY', 'AFRICASTALKING_WEBHOOK_SECRET'] as const) : []),
    ...(live('email')
      ? v.EMAIL_PROVIDER === 'gmail'
        ? (['GMAIL_USER', 'GMAIL_APP_PASSWORD'] as const)
        : [
            v.EMAIL_PROVIDER === 'resend'
              ? ('RESEND_API_KEY' as const)
              : ('SENDGRID_API_KEY' as const),
          ]
      : []),
  ];
  for (const key of required) {
    if (!v[key]) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: `Needed when CHANNEL_MODE is ${v.CHANNEL_MODE}`,
      });
    }
  }
});

/** Checks a set of settings (exported so the production rules can be tested). */
export const validateEnv = (source: Record<string, string | undefined>) =>
  withProviderKeys.safeParse(source);

const parsed = validateEnv(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables. Check backend/.env against backend/.env.example:');
  console.error(z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;
