import type { Prisma } from '../generated/prisma/client.js';

// Takes a consultant off all work and returns their open cases to the queue.
export async function endConsultantWork(tx: Prisma.TransactionClient, consultantId: string) {
  const live = { consultantId, status: { in: ['OFFERED' as const, 'ACTIVE' as const] } };
  await tx.confession.updateMany({
    where: { assignments: { some: live }, status: { in: ['OFFERED', 'ASSIGNED'] } },
    data: { status: 'AWAITING_ASSIGNMENT' },
  });
  await tx.assignment.updateMany({ where: live, data: { status: 'ENDED' } });
  await tx.helpRequest.updateMany({ where: { consultantId, status: 'ACTIVE' }, data: { status: 'WAITING', consultantId: null, acceptedAt: null, escalatedAt: null } });
  await tx.consultant.update({ where: { id: consultantId }, data: { status: 'SUSPENDED', available: false, onCall: false, shifts: [] } });
}
