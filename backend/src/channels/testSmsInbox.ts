// "Test SMS" (presentation only, SMS_TEST_INBOX): while SMS is in mock mode, every SMS the system
// would have sent (codes, urgent alerts) is kept here for 24 hours so an admin can show it on
// screen. Nothing reaches a phone, and the page says so. Kept in Redis: the API and the worker
// both add to it. The number is masked; the text is kept because it is what the demo shows.
import { env } from '../config/env.js';
import { maskAddress } from '../lib/mask.js';
import { redis } from '../lib/redis.js';

const KEY = 'sms:test-inbox';
const KEEP = 50;
const DAY_SECONDS = 24 * 60 * 60;

export interface TestSms {
  to: string;
  text: string;
  at: string;
}

/** Is the "Test SMS" page in use? Only when switched on and SMS is not really being sent. */
export function testSmsInboxOn(): boolean {
  return env.SMS_TEST_INBOX && (env.CHANNEL_MODE === 'mock' || env.MOCK_CHANNELS.includes('sms'));
}

export async function recordTestSms(to: string, text: string): Promise<void> {
  const item: TestSms = { to: maskAddress(to), text, at: new Date().toISOString() };
  await redis
    .multi()
    .lpush(KEY, JSON.stringify(item))
    .ltrim(KEY, 0, KEEP - 1)
    .expire(KEY, DAY_SECONDS)
    .exec();
}

/** Newest first. */
export async function readTestSms(): Promise<TestSms[]> {
  const items = await redis.lrange(KEY, 0, KEEP - 1);
  return items.map((item) => JSON.parse(item) as TestSms);
}

export async function clearTestSms(): Promise<void> {
  await redis.del(KEY);
}
