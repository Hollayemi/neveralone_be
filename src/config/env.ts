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
  paystackKey: (process.env.PAYSTACK_SECRET_KEY || '').trim(),
  paystackUrl: process.env.PAYSTACK_API_URL || 'https://api.paystack.co',
  paymentEmailDomain: process.env.PAYMENT_EMAIL_DOMAIN || 'oluwasusistephen@gmail.com',
  corsOrigins: required('CORS_ORIGINS').split(',').map((o) => o.trim()),
  isProduction: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT ?? 5002),
  trustProxy: Number(process.env.TRUST_PROXY ?? 0),
  // Web push. Generate a pair with: npx web-push generate-vapid-keys
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY || '',
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || '',
  vapidSubject: process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
  // Brevo alerts for consultants. Without a key, none are sent.
  brevoKey: process.env.BREVO_API_KEY || '',
  brevoUrl: process.env.BREVO_API_URL || 'https://api.brevo.com/v3',
  brevoSenderEmail: process.env.BREVO_SENDER_EMAIL || '',
  brevoSenderName: process.env.BREVO_SENDER_NAME || 'Never Alone',
  brevoSmsSender: process.env.BREVO_SMS_SENDER || '',
};
