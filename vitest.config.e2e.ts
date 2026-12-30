import { defineConfig } from 'vitest/config';

// Needs a throwaway PostgreSQL database. Its name must contain "test", because it is wiped.
const database = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/neveralone_test';

export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    globalSetup: ['test/setup.ts'],
    testTimeout: 30_000,
    env: {
      TEST_DATABASE_URL: database,
      DATABASE_URL: database,
      JWT_SECRET: 'test-secret-test-secret-test-secret-1234',
      DATA_KEY: '11'.repeat(32),
      CORS_ORIGINS: 'http://localhost:3000',
      PAYSTACK_SECRET_KEY: '',
      BREVO_API_KEY: 'test-key',
      BREVO_API_URL: 'http://127.0.0.1:5599/v3',
      BREVO_SENDER_EMAIL: 'alerts@example.com',
      BREVO_SMS_SENDER: 'Quiet',
    },
  },
});
