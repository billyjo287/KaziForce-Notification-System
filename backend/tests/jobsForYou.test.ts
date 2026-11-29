// Workers see jobs "for you" first: their area and skills, then their area, then their skills,
// then the rest (FR-2.1). A worker's area is required; skills are optional.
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

describe('jobs for you', () => {
  it('ranks area + skill, then area, then skill, then the rest, and labels why', async () => {
    const [home, away] = await prisma.location.findMany({ take: 2, orderBy: { name: 'asc' } });
    const [mine, other] = await prisma.skill.findMany({ take: 2, orderBy: { nameEn: 'asc' } });
    const email = uniqueEmail('foryou');
    const worker = await prisma.user.create({
      data: {
        email,
        passwordHash: await bcrypt.hash(PASSWORD, 4),
        name: 'For You Tester',
        role: 'worker',
        onboardingCompletedAt: new Date(),
        locationId: home!.id,
        skills: { connect: [{ id: mine!.id }] },
      },
    });
    const employer = await prisma.user.findFirstOrThrow({ where: { role: 'business' } });
    const tag = `FY${Date.now()}`;
    const make = (title: string, locationId: string, skillId: string, minutesAgo: number) =>
      prisma.job.create({
        data: {
          employerId: employer.id,
          title: `${tag} ${title}`,
          description: 'A job used to check the order of the list.',
          locationId,
          skillId,
          deadline: new Date(Date.now() + 86_400_000),
          createdAt: new Date(Date.now() - minutesAgo * 60_000),
        },
      });
    // Created so that "newest first" alone would give the opposite order.
    await make('both', home!.id, mine!.id, 40);
    await make('area', home!.id, other!.id, 30);
    await make('skill', away!.id, mine!.id, 20);
    await make('none', away!.id, other!.id, 10);

    const { token } = await login(app, email);
    const items: { title: string; match: string | null }[] = [];
    for (let page = 1; ; page++) {
      const res = await request(app).get('/api/jobs').query({ page }).set(auth(token)).expect(200);
      items.push(...res.body.items);
      if (items.length >= res.body.total) break;
    }
    const ours = items.filter((j) => j.title.startsWith(tag));
    expect(ours.map((j) => [j.title.replace(`${tag} `, ''), j.match])).toEqual([
      ['both', 'both'],
      ['area', 'area'],
      ['skill', 'skill'],
      ['none', null],
    ]);
    // Every "for you" job comes before every other job.
    const firstOther = items.findIndex((j) => j.match === null);
    expect(items.slice(firstOther).every((j) => j.match === null)).toBe(true);

    // A filter still narrows the list.
    const filtered = await request(app)
      .get('/api/jobs')
      .query({ locationId: away!.id })
      .set(auth(token))
      .expect(200);
    expect(
      filtered.body.items.every((j: { location: { id: string } }) => j.location.id === away!.id),
    ).toBe(true);

    // The area cannot be removed; skills can.
    const noArea = await request(app)
      .patch('/api/me/profile')
      .set(auth(token))
      .send({ locationId: null })
      .expect(400);
    expect(noArea.body.error.code).toBe('area_required');
    await request(app).patch('/api/me/profile').set(auth(token)).send({ skillIds: [] }).expect(200);
    const after = await prisma.user.findUniqueOrThrow({
      where: { id: worker.id },
      include: { skills: true },
    });
    expect(after.locationId).toBe(home!.id);
    expect(after.skills).toHaveLength(0);
  });
});
