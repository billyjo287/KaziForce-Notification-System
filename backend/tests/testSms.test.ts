// "Test SMS" page (SMS_TEST_INBOX): SMS kept in mock mode can be shown on screen to an admin.
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAdapters } from '../src/channels/index.js';
import { clearTestSms } from '../src/channels/testSmsInbox.js';
import { env } from '../src/config/env.js';
import { logger } from '../src/lib/logger.js';
import { prisma } from '../src/lib/prisma.js';
import { ADMIN_EMAIL, ADMIN_PASSWORD, auth, login, testApp } from './helpers.js';

const app = testApp();
let adminToken: string;
let workerToken: string;

beforeAll(async () => {
  adminToken = (await login(app, ADMIN_EMAIL, ADMIN_PASSWORD)).token;
  workerToken = (await login(app, 'worker1@example.com')).token;
});
afterEach(async () => {
  env.SMS_TEST_INBOX = false;
  await clearTestSms();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe('Test SMS (presentation)', () => {
  it('off by default: nothing kept', async () => {
    const sms = createAdapters({ mode: 'mock', logger }).sms;
    await sms.sendText('+254712345678', 'Your KaziForce code is 123456.');
    const res = await request(app).get('/api/admin/test-sms').set(auth(adminToken)).expect(200);
    expect(res.body).toEqual({ on: false, items: [] });
  });

  it('on: mock SMS appear for the admin, number masked, newest first; others cannot see them', async () => {
    env.SMS_TEST_INBOX = true;
    const sms = createAdapters({ mode: 'mock', logger }).sms;
    await sms.sendText('+254712345678', 'Your KaziForce code is 123456.');
    await sms.sendText('+254712345678', 'URGENT: new job near you.');

    const res = await request(app).get('/api/admin/test-sms').set(auth(adminToken)).expect(200);
    expect(res.body.on).toBe(true);
    expect(res.body.items.map((i: { text: string }) => i.text)).toEqual([
      'URGENT: new job near you.',
      'Your KaziForce code is 123456.',
    ]);
    expect(res.body.items[0].to).toBe('07•• ••• 678');

    await request(app).get('/api/admin/test-sms').set(auth(workerToken)).expect(403);
    await request(app).delete('/api/admin/test-sms').set(auth(adminToken)).expect(204);
    const empty = await request(app).get('/api/admin/test-sms').set(auth(adminToken)).expect(200);
    expect(empty.body.items).toEqual([]);
  });
});
