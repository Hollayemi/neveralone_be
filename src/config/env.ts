import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile();

function required(name: string, minLength = 1): string {
  const value = process.env[name];
  if (!value || value.length < minLength) {
    throw new Error(`${name} must be set (at least ${minLength} characters)`);
  }
  return value;
}

export const env = {
  databaseUrl: required('DATABASE_URL'),
  jwtSecret: required('JWT_SECRET', 32),
  // 32 random bytes as 64 hex characters. Losing it makes stored text unreadable.
  dataKey: Buffer.from(required('DATA_KEY', 64), 'hex'),
  paystackKey: process.env.PAYSTACK_SECRET_KEY || '',
  paymentEmailDomain: process.env.PAYMENT_EMAIL_DOMAIN || 'example.com',
  corsOrigins: required('CORS_ORIGINS').split(',').map((o) => o.trim()),
  isProduction: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT ?? 5002),
  trustProxy: Number(process.env.TRUST_PROXY ?? 0),
};
