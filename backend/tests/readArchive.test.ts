// The inbox keeps every unread alert and only the 10 newest read ones; older read alerts move
// out and can be downloaded as a CSV file ("Older read alerts"). Search still finds them.
import bcrypt from 'bcrypt';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { prisma } from '../src/lib/prisma.js';
import { closeApiQueues } from '../src/lib/queue.js';
import { redis } from '../src/lib/redis.js';
import { auth, login, PASSWORD, testApp, uniqueEmail } from './helpers.js';

const app = testApp();

afterAll(async () => {
  await closeApiQueues();
  await redis.quit();
  await prisma.$disconnect();
});

describe('older read alerts', () => {
  it('keeps unread and the 10 newest read alerts; the rest go to the CSV', async () => {
    const email = uniqueEmail('archive');
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: await bcrypt.hash(PASSWORD, 4),
        name: 'Archive Tester',
        role: 'worker',
        onboardingCompletedAt: new Date(),
      },
    });
    const start = Date.now() - 20 * 3_600_000;
    // 14 read alerts (oldest first) and 3 unread ones, the unread ones the oldest of all.
    for (let i = 0; i < 17; i++) {
      const createdAt = new Date(start + i * 60_000 + (i < 3 ? -86_400_000 : 0));
      await prisma.notification.create({
        data: {
          recipientId: user.id,
          recipientRole: 'worker',
          senderRole: 'system',
          type: 'announcement',
          category: 'announcement',
          title: i < 3 ? `Unread ${i}` : `Read ${i}`,
          message: i === 3 ? 'The oldest read one, with "quotes", and a comma' : 'Something',
          status: 'sent',
          predictedPriority: 'low',
          createdAt,
          readAt: i < 3 ? null : new Date(createdAt.getTime() + 1000),
        },
      });
    }
    const { token } = await login(app, email);

    const inbox = (await request(app).get('/api/notifications').set(auth(token)).expect(200)).body
      .items as { title: string; readAt: string | null }[];
    expect(inbox.filter((n) => n.readAt === null)).toHaveLength(3);
    expect(inbox.filter((n) => n.readAt !== null)).toHaveLength(10);
    expect(inbox.map((n) => n.title)).not.toContain('Read 3');

    await request(app)
      .get('/api/notifications/archive')
      .set(auth(token))
      .expect(200, { count: 4, kept: 10 });

    const csv = await request(app)
      .get('/api/notifications/archive.csv')
      .set(auth(token))
      .expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const lines = csv.text.replace('﻿', '').trim().split(/\r?\n/);
    expect(lines[0]).toBe('Received (Kenya time),Read,Priority,From,Title,Message');
    expect(lines).toHaveLength(5);
    expect(csv.text).toContain('"The oldest read one, with ""quotes"", and a comma"');
    expect(csv.text).not.toContain('Unread');

    // Search still looks through everything, including what moved out of the inbox.
    const found = await request(app)
      .get('/api/notifications')
      .query({ q: 'oldest read' })
      .set(auth(token))
      .expect(200);
    expect(found.body.items).toHaveLength(1);

    // Another person never sees these.
    const other = await login(app, 'worker2@example.com');
    const theirs = await request(app).get('/api/notifications/archive.csv').set(auth(other.token));
    expect(theirs.text).not.toContain('Archive Tester');
    expect(theirs.text).not.toContain('The oldest read one');
  });
});
