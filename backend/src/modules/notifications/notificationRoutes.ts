// The user's in-app alerts: the list (also used to catch up after a lost live connection) and
// the user's actions on them: read / unread, "Not important to me" and following the main link.
// Those actions are also training signals for the ML phase (CLAUDE.md section 6).
import { Router } from 'express';
import { z } from 'zod';
import { conflict, notFound } from '../../lib/httpError.js';
import { prisma } from '../../lib/prisma.js';
import { idParam, parse } from '../../lib/validate.js';
import { currentUser, requireAuth } from '../../middleware/auth.js';
import { csvLine } from '../admin/trainingExport.js';
import { notificationInclude as include, serializeNotification as serialize } from './serialize.js';

const updateSchema = z
  .object({
    ids: z.array(z.uuid()).min(1).max(100),
    read: z.boolean().optional(),
    notImportant: z.boolean().optional(),
    /** The user followed the alert's main action (e.g. "View job"). */
    clicked: z.literal(true).optional(),
    /** "This was urgent for me" (BT-15), or its Undo. */
    urgentForMe: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.read !== undefined ||
      v.notImportant !== undefined ||
      v.clicked !== undefined ||
      v.urgentForMe !== undefined,
    'Nothing to change',
  );

/** The optional "why?" after "Not important to me" (feedback and a training signal). */
export const NOT_IMPORTANT_REASONS = [
  'not_my_work',
  'too_far',
  'pay_too_low',
  'not_available',
  'too_many',
  'other',
] as const;
const feedbackSchema = z.object({
  reason: z.enum(NOT_IMPORTANT_REASONS),
  note: z.string().trim().max(300).optional(),
});

const searchSchema = z.object({
  q: z.string().trim().max(100).optional(),
  /** "Show older alerts" (BT-21): the 200 before this moment (the oldest one on screen). */
  before: z.iso.datetime().optional(),
});
/** Alerts per page: the newest 200 first, then 200 more each time. */
export const ALERTS_PAGE = 200;
/**
 * Read alerts kept in the inbox. Older read alerts move out of the inbox and can be downloaded
 * as a CSV file ("Older read alerts"); unread alerts always stay, and search still finds all.
 */
export const READ_KEPT = 10;
const visibleStatus = { in: ['sent', 'held', 'failed'] as ('sent' | 'held' | 'failed')[] };

/** Ids of the newest READ_KEPT read alerts: the only read ones that stay in the inbox. */
async function keptReadIds(recipientId: string) {
  const kept = await prisma.notification.findMany({
    where: { recipientId, status: visibleStatus, readAt: { not: null } },
    orderBy: { createdAt: 'desc' },
    take: READ_KEPT,
    select: { id: true },
  });
  return kept.map((n) => n.id);
}
/** The read alerts that have moved out of the inbox. */
const archivedWhere = (recipientId: string, kept: string[]) => ({
  recipientId,
  status: visibleStatus,
  readAt: { not: null },
  id: { notIn: kept },
});

export function notificationRoutes() {
  const router = Router();
  router.use(requireAuth);

  router.get('/', async (req, res) => {
    const me = currentUser(req);
    // ?q=words: search the person's whole history, title and text (SRS FR-NOT-027).
    const { q, before } = parse(searchSchema, req.query);
    const words = q?.split(/\s+/).filter(Boolean) ?? [];
    // The inbox (no search, first page): unread alerts and the newest READ_KEPT read ones.
    const inbox = words.length === 0 && !before;
    const kept = inbox ? await keptReadIds(me.id) : [];
    const notifications = await prisma.notification.findMany({
      // Spam is never shown; notifications still being processed are not ready yet.
      where: {
        recipientId: me.id,
        status: visibleStatus,
        ...(before && { createdAt: { lt: new Date(before) } }),
        ...(inbox && { OR: [{ readAt: null }, { id: { in: kept } }] }),
        // Every word must appear, in the title or the text (any letter case).
        AND: words.map((word) => ({
          OR: [
            { title: { contains: word, mode: 'insensitive' as const } },
            { message: { contains: word, mode: 'insensitive' as const } },
          ],
        })),
      },
      include,
      orderBy: { createdAt: 'desc' },
      take: ALERTS_PAGE,
    });
    // Anything that had not reached this person yet (they were offline) has reached them now.
    await prisma.deliveryLog.updateMany({
      where: {
        channel: 'in_app',
        deliveredAt: null,
        notificationId: { in: notifications.map((n) => n.id) },
      },
      data: { status: 'delivered', deliveredAt: new Date() },
    });
    res.json({ items: notifications.map(serialize) });
  });

  // "Older read alerts": how many have moved out of the inbox, and all of them as a CSV file.
  router.get('/archive', async (req, res) => {
    const me = currentUser(req);
    const count = await prisma.notification.count({
      where: archivedWhere(me.id, await keptReadIds(me.id)),
    });
    res.json({ count, kept: READ_KEPT });
  });

  router.get('/archive.csv', async (req, res) => {
    const me = currentUser(req);
    const rows = await prisma.notification.findMany({
      where: archivedWhere(me.id, await keptReadIds(me.id)),
      orderBy: { createdAt: 'desc' },
      select: {
        createdAt: true,
        readAt: true,
        predictedPriority: true,
        correctedPriority: true,
        title: true,
        message: true,
        sender: { select: { name: true, companyName: true } },
      },
    });
    const kenya = (d: Date | null) =>
      d
        ? d.toLocaleString('en-GB', {
            timeZone: 'Africa/Nairobi',
            dateStyle: 'short',
            timeStyle: 'short',
          })
        : '';
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="kaziforce-read-alerts-${stamp}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.write('\uFEFF');
    res.write(csvLine(['Received (Kenya time)', 'Read', 'Priority', 'From', 'Title', 'Message']));
    for (const n of rows) {
      res.write(
        csvLine([
          kenya(n.createdAt),
          kenya(n.readAt),
          n.correctedPriority ?? n.predictedPriority ?? '',
          n.sender ? (n.sender.companyName ?? n.sender.name) : 'KaziForce',
          n.title,
          n.message,
        ]),
      );
    }
    res.end();
  });

  // Mark one or many as read/unread, (not) important, or clicked. Used by "Mark all as read",
  // Undo and the main action button.
  router.patch('/', async (req, res) => {
    const me = currentUser(req);
    const input = parse(updateSchema, req.body);
    const now = new Date();
    const mine = { id: { in: input.ids }, recipientId: me.id };
    const inApp = { notification: mine, channel: 'in_app' as const };

    await prisma.$transaction(async (tx) => {
      if (input.read === true || input.clicked) {
        await tx.notification.updateMany({
          where: { ...mine, readAt: null },
          data: { readAt: now },
        });
        // First open of the in-app copy: response time = openedAt - sentAt.
        await tx.deliveryLog.updateMany({
          where: { ...inApp, openedAt: null },
          data: { openedAt: now },
        });
      } else if (input.read === false) {
        await tx.notification.updateMany({ where: mine, data: { readAt: null } });
      }
      if (input.clicked) {
        await tx.deliveryLog.updateMany({
          where: { ...inApp, clickedAt: null },
          data: { clickedAt: now },
        });
      }
      if (input.urgentForMe !== undefined) {
        // Only alerts the classifier did NOT call urgent: that is the useful signal.
        await tx.notification.updateMany({
          where: {
            ...mine,
            // Written as what IS allowed: in SQL "not urgent" is never true for an empty field.
            OR: [
              { correctedPriority: { in: ['medium', 'low'] } },
              { correctedPriority: null, predictedPriority: { in: ['medium', 'low'] } },
              { correctedPriority: null, predictedPriority: null },
            ],
          },
          data: {
            markedUrgentByUser: input.urgentForMe,
            markedUrgentAt: input.urgentForMe ? now : null,
          },
        });
      }
      if (input.notImportant !== undefined) {
        await tx.notification.updateMany({
          where: mine,
          data: {
            markedNotImportant: input.notImportant,
            markedNotImportantAt: input.notImportant ? now : null,
            // Undo also forgets the reason given.
            ...(!input.notImportant && { notImportantReason: null, notImportantNote: null }),
          },
        });
        await tx.deliveryLog.updateMany({
          where: inApp,
          data: { dismissedAt: input.notImportant ? now : null },
        });
      }
    });

    const updated = await prisma.notification.findMany({ where: mine, include });
    res.json({ items: updated.map(serialize) });
  });

  // Optional: why an alert was "Not important to me". Only after marking it so.
  router.post('/:id/feedback', async (req, res) => {
    const me = currentUser(req);
    const { id } = parse(idParam, req.params);
    const input = parse(feedbackSchema, req.body);
    const n = await prisma.notification.findFirst({ where: { id, recipientId: me.id } });
    if (!n) throw notFound();
    if (!n.markedNotImportant) {
      throw conflict('not_marked', 'Mark the alert as not important first.');
    }
    await prisma.notification.update({
      where: { id },
      data: { notImportantReason: input.reason, notImportantNote: input.note || null },
    });
    res.json({ ok: true });
  });

  return router;
}
