import { randomInt } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';

const first = ['Quiet', 'Gentle', 'Steady', 'Morning', 'Still', 'Bright', 'Humble', 'Patient', 'Kind', 'Warm', 'Calm', 'Clear', 'True', 'Brave', 'Golden', 'Tender'];
const second = ['River', 'Cedar', 'Harbour', 'Meadow', 'Lantern', 'Olive', 'Path', 'Shore', 'Garden', 'Dawn', 'Brook', 'Grove', 'Ridge', 'Willow', 'Star', 'Well'];



// The community name is separate from the anonymous ID that consultants see.
export async function ensureAlias(prisma: PrismaService, userId: string) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const { alias } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { alias: true } });
    if (alias) return alias;
    const next = `${first[randomInt(first.length)]} ${second[randomInt(second.length)]} ${randomInt(100, 1000)}`;
    try {
      await prisma.user.updateMany({ where: { id: userId, alias: null }, data: { alias: next } });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    }
  }
  throw new Error('Could not choose a community name');
}
