'use strict';
const { z } = require('zod');
const prisma = require('../utils/prisma');

const pageSchema = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(30), unreadOnly: z.enum(['true', 'false']).default('false') }).strict();
function validationError(result, res) {
  if (result.success) return false;
  res.status(400).json({ error: 'Invalid query', details: result.error.issues.map(({ path, message }) => ({ field: path.join('.'), message })) });
  return true;
}
async function listNotifications(req, res, next) {
  const parsed = pageSchema.safeParse(req.query);
  if (validationError(parsed, res)) return;
  try {
    const where = { userId: req.auth.userId, role: req.auth.role, ...(parsed.data.unreadOnly === 'true' ? { isRead: false } : {}) };
    const [total, unreadCount, notifications] = await Promise.all([
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId: req.auth.userId, role: req.auth.role, isRead: false } }),
      prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (parsed.data.page - 1) * parsed.data.limit, take: parsed.data.limit }),
    ]);
    return res.json({ notifications, unreadCount, pagination: { page: parsed.data.page, limit: parsed.data.limit, total } });
  } catch (error) { return next(error); }
}
async function markRead(req, res, next) {
  try {
    const result = await prisma.notification.updateMany({ where: { id: req.params.id, userId: req.auth.userId, role: req.auth.role }, data: { isRead: true } });
    if (!result.count) return res.status(404).json({ error: 'Notification not found' });
    return res.json({ notification: await prisma.notification.findUnique({ where: { id: req.params.id } }) });
  } catch (error) { return next(error); }
}
module.exports = { listNotifications, markRead };
