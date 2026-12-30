// Makes the first administrator: npm run create-admin -- <sign-in-name> [--safeguarding]
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { AuthService } from '../auth/auth.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const [name, ...flags] = process.argv.slice(2);
const loginName = name?.trim().toLowerCase();
if (!loginName || !/^(?!hope-)[a-z][a-z0-9-]{3,23}$/.test(loginName)) {
  console.error('Usage: npm run create-admin -- <sign-in-name> [--safeguarding]\nThe name is 4 to 24 letters, numbers or hyphens, starting with a letter.');
  process.exit(1);
}
const isSafeguarding = flags.includes('--safeguarding') || undefined;
const prisma = new PrismaService();
try {
  const existing = await prisma.user.findUnique({ where: { loginName } });
  if (existing) {
    await prisma.user.update({ where: { id: existing.id }, data: { role: 'ADMIN', status: 'ACTIVE', isSafeguarding } });
    console.log(`${loginName} is now an administrator.`);
  } else {
    const password = randomBytes(12).toString('base64url');
    const { user, recoveryCode } = await new AuthService(prisma, undefined as never).createAccount(password, 'ADMIN', loginName);
    if (isSafeguarding) await prisma.user.update({ where: { id: user.id }, data: { isSafeguarding } });
    console.log(`Administrator created. Shown once, so save it now.\n\n  Sign-in name:  ${loginName}\n  Password:      ${password}\n  Recovery code: ${recoveryCode}\n\nChange the password after signing in.`);
  }
} finally {
  await prisma.$disconnect();
}
