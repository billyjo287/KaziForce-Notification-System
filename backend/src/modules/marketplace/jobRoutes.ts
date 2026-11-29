// Jobs: browse and apply (workers), post and manage applicants (employers). PRD FR-2.1, FR-2.2.
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { recordEvent } from '../../events/domainEvents.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { badRequest, conflict, notFound } from '../../lib/httpError.js';
import { prisma } from '../../lib/prisma.js';
import type { RateLimiters } from '../../lib/rateLimits.js';
import { PAGE_SIZE, idParam, pageQuery, parse } from '../../lib/validate.js';
import { currentUser, requireAuth, requireRole } from '../../middleware/auth.js';
import { classify } from '../../pipeline/classify.js';
import { jobInclude, serializeJob } from './serializers.js';

const MAX_DEADLINE_DAYS = 90;

const listQuery = z.object({
  locationId: z.uuid().optional(),
  skillId: z.uuid().optional(),
  page: pageQuery,
});

/** Why a job suits this worker: in their area, needing one of their skills, or both. */
export type JobMatch = 'area' | 'skill' | 'both' | null;
const matchOf = (
  job: { locationId: string; skillId: string },
  me: { locationId: string | null; skillIds: string[] },
): JobMatch => {
  const area = me.locationId !== null && job.locationId === me.locationId;
  const skill = me.skillIds.includes(job.skillId);
  return area && skill ? 'both' : area ? 'area' : skill ? 'skill' : null;
};
const MATCH_RANK: Record<string, number> = { both: 3, area: 2, skill: 1, null: 0 };

const postJobSchema = z.object({
  title: z.string().trim().min(5, 'Use at least 5 characters').max(120),
  description: z.string().trim().min(10, 'Use at least 10 characters').max(2000),
  locationId: z.uuid(),
  skillId: z.uuid(),
  pay: z.string().trim().max(80).optional(),
  deadline: z.iso.datetime({ offset: true }),
  urgent: z.boolean().default(false),
});

const applySchema = z.object({ note: z.string().trim().max(500).optional() });

/** Open jobs whose deadline has not passed. */
const openJobs = (): Prisma.JobWhereInput => ({ status: 'open', deadline: { gt: new Date() } });

export function jobRoutes(limits: RateLimiters) {
  const router = Router();
  router.use(requireAuth);

  // Browse open jobs (anyone logged in), newest first, with simple filters.
  router.get('/', async (req, res) => {
    const me = currentUser(req);
    const query = parse(listQuery, req.query);
    const where: Prisma.JobWhereInput = {
      ...openJobs(),
      ...(query.locationId && { locationId: query.locationId }),
      ...(query.skillId && { skillId: query.skillId }),
    };
    const include = {
      ...jobInclude,
      applications: { where: { workerId: me.id }, select: { id: true, status: true } },
    };
    // Workers see "for you" first, like LinkedIn but simple: jobs in their area AND with one of
    // their skills, then their area, then their skills, then the rest; inside each group urgent
    // first, then newest. Filters (place, skill) narrow the list as before.
    const worker =
      me.role === 'worker'
        ? await prisma.user.findUnique({
            where: { id: me.id },
            select: { locationId: true, skills: { select: { id: true } } },
          })
        : null;
    const profile = worker
      ? { locationId: worker.locationId, skillIds: worker.skills.map((s) => s.id) }
      : null;
    const forYou = profile !== null && (profile.locationId !== null || profile.skillIds.length > 0);

    let jobs;
    let total: number;
    if (forYou) {
      // Open jobs are few (they close within 90 days), so rank them all, then take the page.
      const all = await prisma.job.findMany({
        where,
        select: { id: true, locationId: true, skillId: true, urgency: true, createdAt: true },
      });
      const ranked = all.sort(
        (a, b) =>
          MATCH_RANK[String(matchOf(b, profile))]! - MATCH_RANK[String(matchOf(a, profile))]! ||
          Number(b.urgency === 'urgent') - Number(a.urgency === 'urgent') ||
          b.createdAt.getTime() - a.createdAt.getTime(),
      );
      total = ranked.length;
      const pageIds = ranked
        .slice((query.page - 1) * PAGE_SIZE, query.page * PAGE_SIZE)
        .map((j) => j.id);
      const found = await prisma.job.findMany({ where: { id: { in: pageIds } }, include });
      jobs = pageIds.map((id) => found.find((j) => j.id === id)!).filter(Boolean);
    } else {
      [jobs, total] = await Promise.all([
        prisma.job.findMany({
          where,
          include,
          orderBy: [{ urgency: 'desc' }, { createdAt: 'desc' }],
          skip: (query.page - 1) * PAGE_SIZE,
          take: PAGE_SIZE,
        }),
        prisma.job.count({ where }),
      ]);
    }
    res.json({
      items: jobs.map((job) => ({
        ...serializeJob(job),
        myApplication: job.applications[0] ?? null,
        match: profile ? matchOf(job, profile) : null,
      })),
      total,
      page: query.page,
      pageSize: PAGE_SIZE,
    });
  });

  router.get('/:id', async (req, res) => {
    const me = currentUser(req);
    const { id } = parse(idParam, req.params);
    const job = await prisma.job.findUnique({
      where: { id },
      include: {
        ...jobInclude,
        applications: { where: { workerId: me.id }, select: { id: true, status: true } },
        _count: { select: { applications: true } },
      },
    });
    const isOwner = job?.employerId === me.id;
    // Removed and held (suspected scam) jobs: only their own employer and admins (BT-17).
    if (!job || (['removed', 'held'].includes(job.status) && !isOwner && me.role !== 'admin'))
      throw notFound();
    res.json({
      job: {
        ...serializeJob(job),
        myApplication: job.applications[0] ?? null,
        applicantCount: isOwner || me.role === 'admin' ? job._count.applications : undefined,
        isMine: isOwner,
      },
    });
  });

  // Post a job on one page (employers).
  router.post('/', requireRole('business'), limits.postJob, async (req, res) => {
    const me = currentUser(req);
    const input = parse(postJobSchema, req.body);
    const deadline = new Date(input.deadline);
    const maxDeadline = Date.now() + MAX_DEADLINE_DAYS * 24 * 60 * 60 * 1000;
    if (deadline.getTime() <= Date.now() || deadline.getTime() > maxDeadline) {
      throw badRequest('invalid_input', 'Choose a closing time in the future (within 90 days).', {
        fields: { deadline: 'Choose a time in the future, within 90 days' },
      });
    }
    const [location, skill] = await Promise.all([
      prisma.location.count({ where: { id: input.locationId } }),
      prisma.skill.count({ where: { id: input.skillId } }),
    ]);
    if (!location || !skill)
      throw badRequest('invalid_input', 'Choose a place and skill from the list.');

    // Scam check of what the employer wrote, before anyone sees it (same classifier as the
    // alerts: ML service, or the same rules in Node if it does not answer within 500 ms). A job
    // that looks like a scam is "held": no alerts, not listed, until an admin decides.
    const verdict = await classify(
      {
        title: input.title,
        message: input.description,
        type: 'job_alert',
        recipientRole: 'worker',
        senderRole: 'business',
        createdAt: new Date(),
        deadlineAt: deadline,
      },
      { mlServiceUrl: env.ML_SERVICE_URL, timeoutMs: env.ML_TIMEOUT_MS },
    );
    const held = verdict.isSpam;

    const job = await prisma.$transaction(async (tx) => {
      const created = await tx.job.create({
        data: {
          employerId: me.id,
          title: input.title,
          description: input.description,
          locationId: input.locationId,
          skillId: input.skillId,
          pay: input.pay || null,
          deadline,
          urgency: input.urgent ? 'urgent' : 'normal',
          spamScore: verdict.spamScore,
          spamReasons: verdict.explanation,
          ...(held && { status: 'held', heldAt: new Date() }),
        },
        include: jobInclude,
      });
      if (held) return created; // announced only if an admin publishes it
      await recordEvent(tx, 'job.posted', {
        jobId: created.id,
        employerId: me.id,
        locationId: created.locationId,
        skillId: created.skillId,
        urgent: input.urgent,
      });
      return created;
    });
    res.status(201).json({ job: serializeJob(job) });
  });

  // One-tap apply with an optional short note (workers).
  router.post('/:id/apply', requireRole('worker'), limits.apply, async (req, res) => {
    const me = currentUser(req);
    const { id } = parse(idParam, req.params);
    const { note } = parse(applySchema, req.body ?? {});
    const job = await prisma.job.findFirst({ where: { id, ...openJobs() } });
    if (!job) throw conflict('job_closed', 'This job is no longer open.');

    const existing = await prisma.application.findUnique({
      where: { jobId_workerId: { jobId: id, workerId: me.id } },
    });
    if (existing) throw conflict('already_applied', 'You have already applied for this job.');

    const application = await prisma.$transaction(async (tx) => {
      const created = await tx.application.create({
        data: { jobId: id, workerId: me.id, note: note || null },
      });
      await recordEvent(tx, 'application.created', {
        applicationId: created.id,
        jobId: id,
        workerId: me.id,
        employerId: job.employerId,
      });
      return created;
    });
    res.status(201).json({ application: { id: application.id, status: application.status } });
  });

  return router;
}
