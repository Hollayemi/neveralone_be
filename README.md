# Never Alone (API)

NestJS, Prisma and PostgreSQL. The web app lives in
[neveralone](https://github.com/Hollayemi/neveralone).

## Run it

```bash
npm ci
cp .env.example .env      # fill in the required values
npm run db:deploy         # apply database migrations
npm run build
npm run create-admin -- your-sign-in-name --safeguarding
npm run start:prod
```

`create-admin` prints a password and recovery code once. `--safeguarding` lets that administrator
read a conversation that has been reported.

## Tests

The tests erase the database they run against, so give them their own (the name must contain "test").

```bash
createdb neveralone_test
TEST_DATABASE_URL=postgresql://postgres@localhost:5432/neveralone_test npm test
```

## Going live

1. Run one instance only. Reminders, offer expiry and escalation are scheduled inside the process.
2. Host the app and API under one domain (`app.` and `api.`), or the sign-in cookie will not work.
3. Set `NODE_ENV=production`, `TRUST_PROXY`, `PAYSTACK_SECRET_KEY` and `PAYMENT_EMAIL_DOMAIN`.
4. In Paystack, set the webhook to `https://api.your-domain/api/v1/payments/webhook`.
   Enable USD on the account before offering it.
5. Set the VAPID keys and the Brevo key and verified sender.
6. Sign in as administrator, open `/admin` and set the emergency number, helpline and prices.
7. Add consultants. Each must accept the code of conduct before receiving cases.
8. Have consultants choose on-call hours, and check the rota on `/admin` for gaps.

## Things to know

- Accounts that existed before this version are asked to confirm their age at next sign-in.
  Existing consultants must accept the code of conduct before new offers reach them.
- Age is self-declared. It is not verified.
- Payments are not refundable. A second payment adds another period, and a payment that arrives after
  a case was closed opens it again.
- If payments fail, sign in as administrator and use `/admin` > Settings > Test connection. Only the
  secret key (`sk_...`) is needed; the public key is not used.
- Donations are recorded and totalled. Paying consultants is done outside the app.
- Voice notes are stored encrypted in the database. Move them to object storage as use grows.
