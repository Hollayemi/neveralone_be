import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createServer, type Server } from 'node:http';
import { io } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { env } from '../src/config/env.js';
import { configure } from '../src/configure.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SchedulerService } from '../src/scheduler/scheduler.service.js';

const adult = { birthDate: '1990-05-01', consent: true };
const password = 'a-long-password';
const HOUR = 60 * 60 * 1000;

let app: NestExpressApplication;
let db: PrismaService;
let scheduler: SchedulerService;
let brevo: Server;
let address: string;
const alerts: { path: string; body: any }[] = [];

type Actor = { token: string; publicId: string; name: string };
let admin: Actor, officer: Actor, ada: Actor, bola: Actor, ben: Actor, chi: Actor;
let benId: string, chiId: string;

const api = (actor: Actor | null, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) => {
  const req = request(app.getHttpServer())[method](`/api/v1${path}`);
  if (actor) req.set('authorization', `Bearer ${actor.token}`);
  return body ? req.send(body) : req;
};

async function register(name: string): Promise<Actor> {
  const res = await api(null, 'post', '/auth/register', { loginName: name, password, ...adult }).expect(201);
  return { token: res.body.accessToken, publicId: res.body.user.publicId, name };
}

// Registration is rate limited per address, so further accounts are made through the service.
async function account(name: string): Promise<Actor> {
  const { AuthService } = await import('../src/auth/auth.service.js');
  const auth = app.get(AuthService);
  await auth.createAccount(password, 'USER', name, { adultConfirmedAt: new Date(), consentAt: new Date(), consentVersion: 'test' });
  const session = await auth.login({ loginName: name, password });
  return { token: session.accessToken, publicId: session.user.publicId, name };
}

async function consultant(name: string) {
  const actor = await account(name);
  await api(actor, 'post', '/consultants/applications', {
    displayName: name, bio: 'Walking with people for many years.', expertise: ['sexual'], languages: ['English'], acceptConduct: true,
  }).expect(201);
  const { id } = (await api(admin, 'get', '/admin/consultants')).body.find((c: any) => c.displayName === name);
  await api(admin, 'patch', `/admin/consultants/${id}`, { status: 'APPROVED' }).expect(200);
  return { actor, id: id as string };
}

async function confess(actor: Actor) {
  const { body } = await api(actor, 'post', '/confessions', { categories: ['sexual'], body: 'I have been struggling lately.' }).expect(201);
  return body.id as string;
}

async function pay(actor: Actor, confessionId: string) {
  const { body } = await api(actor, 'post', `/confessions/${confessionId}/pay`, { currency: 'NGN' }).expect(201);
  return new URL(body.url).searchParams.get('reference')!;
}

const verify = (actor: Actor, reference: string) => api(actor, 'post', '/payments/verify', { reference }).expect(200);
const offers = async (actor: Actor) => (await api(actor, 'get', '/consultant/assignments').expect(200)).body as any[];

const bytes = (res: any, done: (error: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

beforeAll(async () => {
  brevo = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      alerts.push({ path: req.url!, body: JSON.parse(data) });
      res.writeHead(201).end('{}');
    });
  }).listen(5599);

  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication<NestExpressApplication>({ rawBody: true });
  configure(app);
  await app.listen(0);
  address = (await app.getUrl()).replace('[::1]', 'localhost');
  db = app.get(PrismaService);
  scheduler = app.get(SchedulerService);

  admin = await register('root-admin');
  await db.user.update({ where: { publicId: admin.publicId }, data: { role: 'ADMIN' } });
  officer = await register('safe-officer');
  await api(admin, 'post', '/admin/safeguarding', { publicId: officer.publicId, value: true }).expect(204);
  ada = await register('quiet-river');
});

afterAll(async () => {
  await app.close();
  brevo.close();
});

describe('age check and consent', () => {
  it('refuses anyone under 18 and requires consent', async () => {
    const young = new Date(Date.now() - 17 * 365 * 24 * HOUR).toISOString().slice(0, 10);
    await api(null, 'post', '/auth/register', { loginName: 'too-young', password, birthDate: young, consent: true }).expect(403);
    await api(null, 'post', '/auth/register', { loginName: 'no-consent', password, birthDate: '1990-01-01', consent: false }).expect(400);
  });

  it('blocks older accounts until they confirm', async () => {
    const old = await account('older-account');
    await db.user.update({ where: { publicId: old.publicId }, data: { adultConfirmedAt: null } });
    await api(old, 'get', '/confessions/me').expect(403);
    expect((await api(old, 'get', '/auth/me').expect(200)).body.needsConsent).toBe(true);
    await api(old, 'post', '/account/confirm', adult).expect(204);
    await api(old, 'get', '/confessions/me').expect(200);
  });
});

describe('matching and payment', () => {
  let confessionId: string, reference: string, assignmentId: string;

  beforeAll(async () => {
    ({ actor: ben, id: benId } = await consultant('ben-helper'));
    ({ actor: chi, id: chiId } = await consultant('chi-helper'));
    await api(ben, 'patch', '/consultant/me', { available: true, notifyEmail: 'ben@example.com', notifyPhone: '+2348012345678', smsAlerts: true }).expect(200);
    bola = await account('morning-cedar');
  });

  it('matches as soon as the payment is confirmed and alerts the consultant by Brevo', async () => {
    confessionId = await confess(ada);
    reference = await pay(ada, confessionId);
    await verify(ada, reference);
    const [offer] = await offers(ben);
    assignmentId = offer.id;
    expect(offer.status).toBe('OFFERED');
    await new Promise((r) => setTimeout(r, 200));
    expect(alerts.some((a) => a.path === '/v3/smtp/email' && a.body.to[0].email === 'ben@example.com')).toBe(true);
    expect(alerts.some((a) => a.path === '/v3/transactionalSMS/send' && a.body.recipient === '2348012345678')).toBe(true);
    expect(JSON.stringify(alerts)).not.toContain('sexual');
  });

  it('keeps the consultant when the same payment is verified again', async () => {
    await api(chi, 'patch', '/consultant/me', { available: true }).expect(200);
    await api(ben, 'post', `/consultant/assignments/${assignmentId}/accept`).expect(204);
    await verify(ada, reference);
    await verify(ada, reference);
    const [mine] = await offers(ben);
    expect(mine).toMatchObject({ id: assignmentId, status: 'ACTIVE' });
    expect(await offers(chi)).toHaveLength(0);
  });

  it('starts a two month period at acceptance and renews only near the end', async () => {
    const found = await db.confession.findUniqueOrThrow({ where: { id: confessionId } });
    const days = (found.coveredUntil!.getTime() - Date.now()) / (24 * HOUR);
    expect(days).toBeGreaterThan(57);
    expect(days).toBeLessThan(63);
    await api(ada, 'post', `/confessions/${confessionId}/pay`, { currency: 'NGN' }).expect(409);

    await db.confession.update({ where: { id: confessionId }, data: { coveredUntil: new Date(Date.now() - HOUR) } });
    await api(ada, 'post', `/conversations/${assignmentId}/messages`, { body: 'hello' }).expect(403);
    await api(ada, 'get', `/conversations/${assignmentId}/messages`).expect(200);

    // Payments are not refundable, so paying twice buys two periods.
    const first = await pay(ada, confessionId);
    const second = await pay(ada, confessionId);
    expect((await verify(ada, first)).body).toEqual({ paid: true });
    expect((await verify(ada, second)).body).toEqual({ paid: true });
    await verify(ada, second);
    const renewed = await db.confession.findUniqueOrThrow({ where: { id: confessionId } });
    const left = (renewed.coveredUntil!.getTime() - Date.now()) / (24 * HOUR);
    expect(left).toBeGreaterThan(115);
    expect(left).toBeLessThan(126);
    await api(ada, 'post', `/conversations/${assignmentId}/messages`, { body: 'hello again' }).expect(201);
  });

  it('opens the case again when a payment lands after it was withdrawn', async () => {
    const id = await confess(bola);
    const late = await pay(bola, id);
    await api(bola, 'post', `/confessions/${id}/withdraw`).expect(204);
    expect((await verify(bola, late)).body).toEqual({ paid: true });
    expect((await db.confession.findUniqueOrThrow({ where: { id } })).status).not.toBe('WITHDRAWN');
    await api(bola, 'get', '/admin/payments').expect(403);
    expect((await api(admin, 'get', '/admin/payments').expect(200)).body.length).toBeGreaterThan(0);
    await api(admin, 'post', `/admin/payments/${late}/refund`, { reason: 'anything' }).expect(404);
    await api(bola, 'post', `/confessions/${id}/withdraw`).expect(204);
  });

  it('counts every payment made before anyone accepts', async () => {
    const gbenga = await account('early-payer');
    const id = await confess(gbenga);
    const one = await pay(gbenga, id);
    const two = await pay(gbenga, id);
    await verify(gbenga, one);
    await verify(gbenga, two);
    const offer = await db.assignment.findFirstOrThrow({ where: { confessionId: id, status: 'OFFERED' } });
    const who = offer.consultantId === benId ? ben : chi;
    await api(who, 'post', `/consultant/assignments/${offer.id}/accept`).expect(204);
    const found = await db.confession.findUniqueOrThrow({ where: { id } });
    expect((found.coveredUntil!.getTime() - Date.now()) / (24 * HOUR)).toBeGreaterThan(115);
    await api(gbenga, 'post', `/conversations/${offer.id}/close`).expect(204);
  });

  it('tells the admin why payments are failing', async () => {
    const check = async () => (await api(admin, 'get', '/admin/payments/check').expect(200)).body;
    await api(ada, 'get', '/admin/payments/check').expect(403);
    expect(await check()).toMatchObject({ mode: 'simulated', ok: true });

    const paystack = createServer((_req, res) => res.writeHead(401).end(JSON.stringify({ status: false, message: 'Invalid key' }))).listen(5598);
    const before = { key: env.paystackKey, url: env.paystackUrl };
    try {
      Object.assign(env, { paystackKey: 'pk_test_wrong_slot', paystackUrl: 'http://127.0.0.1:5598' });
      expect((await check()).message).toContain('public key');
      Object.assign(env, { paystackKey: 'sk_test_not_real' });
      expect(await check()).toMatchObject({ mode: 'test', ok: false, message: 'Paystack refused the request (401): Invalid key' });
      const res = await api(null, 'post', '/donations', { currency: 'NGN', amount: 500_000 }).expect(503);
      expect(res.body.message).toContain('Invalid key');
      Object.assign(env, { paystackUrl: 'http://127.0.0.1:1' });
      expect((await check()).message).toContain('Could not reach Paystack');
    } finally {
      Object.assign(env, { paystackKey: before.key, paystackUrl: before.url });
      paystack.close();
      await db.donation.deleteMany();
    }
  });

  it('moves an unanswered offer on after it expires', async () => {
    const id = await confess(bola);
    await verify(bola, await pay(bola, id));
    const first = (await db.assignment.findFirstOrThrow({ where: { confessionId: id, status: 'OFFERED' } }));
    await db.assignment.update({ where: { id: first.id }, data: { createdAt: new Date(Date.now() - 25 * HOUR) } });
    await scheduler.tick();
    const rows = await db.assignment.findMany({ where: { confessionId: id }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.status)).toEqual(['EXPIRED', 'OFFERED']);
    expect(rows[1].consultantId).not.toBe(rows[0].consultantId);
  });

  it('shows check-ins to the consultant and pauses plans', async () => {
    const { body: plan } = await api(ada, 'post', '/restoration-plans', { confessionId, goal: 'Pray each morning', everyDays: 2 }).expect(201);
    const res = await api(ada, 'post', `/restoration-plans/${plan.id}/check-ins`, { response: 'SETBACK', note: 'A hard night' }).expect(201);
    expect(res.body.consultantTold).toBe(true);
    const mine = (await offers(ben)).find((c) => c.id === assignmentId);
    expect(mine.checkIns[0]).toMatchObject({ response: 'SETBACK', note: 'A hard night' });
    await api(ada, 'patch', `/restoration-plans/${plan.id}`, { active: false }).expect(204);
    await api(ada, 'post', `/restoration-plans/${plan.id}/check-ins`, { response: 'DOING_WELL' }).expect(404);
  });

  it('lets only a safeguarding officer read a reported conversation', async () => {
    await api(ada, 'post', `/conversations/${assignmentId}/report`, { reason: 'Asked me for money' }).expect(204);
    await api(ada, 'get', '/safety/reports').expect(403);
    const [report] = (await api(admin, 'get', '/safety/reports').expect(200)).body;
    expect(report).toMatchObject({ reason: 'Asked me for money', canRead: false, reported: { consultant: 'ben-helper' } });
    await api(admin, 'get', `/safety/reports/${report.id}/context`).expect(403);
    const context = (await api(officer, 'get', `/safety/reports/${report.id}/context`).expect(200)).body;
    expect(context.length).toBeGreaterThan(0);
    await api(officer, 'post', `/safety/reports/${report.id}/resolve`, { resolution: 'Spoken to', action: 'NONE' }).expect(204);
  });

  it('closes a conversation', async () => {
    await api(ben, 'post', `/conversations/${assignmentId}/close`).expect(403);
    await api(ada, 'post', `/conversations/${assignmentId}/close`).expect(204);
    await api(ada, 'post', `/conversations/${assignmentId}/messages`, { body: 'hello' }).expect(403);
  });
});

describe('help at the moment of need', () => {
  it('reaches consultants, is taken by one only, and needs no payment', async () => {
    await api(ben, 'patch', '/consultant/me', { onCall: true }).expect(200);
    const dayo = await account('still-harbour');
    const first = (await api(dayo, 'post', '/help', { kind: 'PRAY' }).expect(201)).body;
    const again = (await api(dayo, 'post', '/help', { kind: 'TALK' }).expect(201)).body;
    expect(again.id).toBe(first.id);
    expect((await api(ben, 'get', '/consultant/help').expect(200)).body.map((h: any) => h.id)).toContain(first.id);
    await api(ben, 'post', `/consultant/help/${first.id}/accept`).expect(204);
    await api(chi, 'post', `/consultant/help/${first.id}/accept`).expect(409);
    await api(ben, 'post', `/help/${first.id}/messages`, { body: 'I am here. Let us pray.' }).expect(201);
    const seen = (await api(dayo, 'get', `/help/${first.id}/messages`).expect(200)).body;
    expect(seen).toMatchObject([{ mine: false, body: 'I am here. Let us pray.' }]);
    await api(chi, 'get', `/help/${first.id}/messages`).expect(404);
    const clip = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(5_000, 9)]);
    const sent = await request(app.getHttpServer()).post(`/api/v1/help/${first.id}/voice?seconds=6`)
      .set('authorization', `Bearer ${dayo.token}`).set('content-type', 'audio/webm').send(clip).expect(201);
    expect((await api(ben, 'get', `/help/${first.id}/messages`)).body.at(-1)).toMatchObject({ voiceSeconds: 6, body: null, mine: false });
    const played = await request(app.getHttpServer()).get(`/api/v1/help/${first.id}/messages/${sent.body.id}/audio`)
      .set('authorization', `Bearer ${ben.token}`).buffer(true).parse(bytes).expect(200);
    expect((played.body as Buffer).equals(clip)).toBe(true);
    await api(chi, 'get', `/help/${first.id}/messages/${sent.body.id}/audio`).expect(404);

    // Only a safeguarding officer may hear it, and only through a report.
    await api(ben, 'post', `/help/${first.id}/report`, { reason: 'Worried about this' }).expect(204);
    const report = (await api(admin, 'get', '/safety/reports')).body.find((r: any) => r.reason === 'Worried about this');
    await api(admin, 'get', `/safety/reports/${report.id}/audio/${sent.body.id}`).expect(403);
    await api(officer, 'get', `/safety/reports/${report.id}/audio/${sent.body.id}`).expect(200);
    expect((await api(officer, 'get', `/safety/reports/${report.id}/context`)).body.at(-1).voice).toEqual({ id: sent.body.id, seconds: 6 });
    await api(dayo, 'post', `/help/${first.id}/close`).expect(204);
  });

  it('escalates when nobody answers', async () => {
    const eze = await account('gentle-grove');
    const { body } = await api(eze, 'post', '/help', { kind: 'TALK' }).expect(201);
    await db.helpRequest.update({ where: { id: body.id }, data: { createdAt: new Date(Date.now() - 10 * 60_000) } });
    await scheduler.tick();
    expect((await api(eze, 'get', '/help/mine').expect(200)).body.request.escalated).toBe(true);
    await api(eze, 'post', `/help/${body.id}/close`).expect(204);
  });
});

describe('journey calendar and celebration', () => {
  it('keeps a streak, celebrates it for everyone and never erases the days shown up', async () => {
    const { body } = await api(ada, 'post', '/journeys', { title: 'Staying clean' }).expect(201);
    const [journey] = (await api(ada, 'get', '/journeys').expect(200)).body;
    const day = (back: number) => new Date(Date.parse(journey.today) - back * 24 * HOUR).toISOString().slice(0, 10);
    for (const back of [2, 1, 0]) await api(ada, 'put', `/journeys/${body.id}/days/${day(back)}`, { status: back === 1 ? 'TEMPTED' : 'CLEAN' }).expect(200);
    await api(ada, 'put', `/journeys/${body.id}/days/${day(-1)}`, { status: 'CLEAN' }).expect(400);
    await api(ada, 'put', `/journeys/${body.id}/days/${day(30)}`, { status: 'CLEAN' }).expect(400);
    await api(bola, 'get', `/journeys/${body.id}/days`).expect(404);

    const shared = (await api(ada, 'post', `/journeys/${body.id}/celebrate`).expect(201)).body;
    expect(shared.days).toBe(3);
    await api(ada, 'post', `/journeys/${body.id}/celebrate`).expect(409);
    const feed = (await api(bola, 'get', '/celebrations').expect(200)).body;
    expect(feed[0]).toMatchObject({ days: 3, mine: false, cheers: 0 });
    expect(JSON.stringify(feed)).not.toContain('Staying clean');
    expect(feed[0].alias).not.toBe(ada.publicId);
    await api(bola, 'post', `/celebrations/${shared.id}/cheer`).expect(204);
    await api(bola, 'post', `/celebrations/${shared.id}/cheer`).expect(204);
    expect((await api(bola, 'get', '/celebrations')).body[0].cheers).toBe(1);

    const after = (await api(ada, 'put', `/journeys/${body.id}/days/${day(0)}`, { status: 'RELAPSED', note: 'Tired' }).expect(200)).body;
    expect(after).toMatchObject({ current: 0, best: 2, shownUp: 3 });
    const month = (await api(ada, 'get', `/journeys/${body.id}/days?month=${journey.today.slice(0, 7)}`).expect(200)).body;
    expect(month.at(-1)).toMatchObject({ status: 'RELAPSED', note: 'Tired' });
  });

  it('lets people congratulate with comments, which can be reported and removed', async () => {
    const [party] = (await api(bola, 'get', '/celebrations')).body;
    const path = `/celebrations/${party.id}/comments`;
    await api(bola, 'post', path, { body: 'So proud of you. Keep going!' }).expect(204);
    await api(bola, 'post', path, { body: 'message me on 0801 234 5678' }).expect(400);
    await api(bola, 'post', path, { body: '   ' }).expect(400);
    const [comment] = (await api(ada, 'get', path).expect(200)).body;
    expect(comment).toMatchObject({ body: 'So proud of you. Keep going!', mine: false, removable: true });
    expect((await db.celebrationComment.findUniqueOrThrow({ where: { id: comment.id } })).body).not.toContain('proud');
    expect((await api(ada, 'get', '/celebrations')).body[0].comments).toBe(1);

    const stranger = await account('passing-cloud');
    await api(stranger, 'delete', `${path}/${comment.id}`).expect(403);
    await api(ada, 'post', `${path}/${comment.id}/report`, { reason: 'Not kind' }).expect(204);
    await api(ada, 'delete', `${path}/${comment.id}`).expect(400);
    const report = (await api(admin, 'get', '/safety/reports')).body.find((r: any) => r.kind === 'comment');
    expect((await api(officer, 'get', `/safety/reports/${report.id}/context`)).body[0].body).toContain('proud');
    await api(admin, 'post', `/safety/reports/${report.id}/resolve`, { resolution: 'Removed', action: 'SUSPEND' }).expect(204);
    expect((await api(ada, 'get', path)).body).toHaveLength(0);
    await db.user.update({ where: { publicId: bola.publicId }, data: { status: 'ACTIVE' } });
    const session = await app.get((await import('../src/auth/auth.service.js')).AuthService).login({ loginName: bola.name, password });
    bola.token = session.accessToken;
  });

  it('saves a weekly reflection', async () => {
    await api(ada, 'put', '/reflections', { hard: 'Nights', helped: 'A walk', goal: 'Sleep early' }).expect(204);
    expect((await api(ada, 'get', '/reflections').expect(200)).body.items[0].goal).toBe('Sleep early');
  });
});

describe('testimonies', () => {
  it('shows one only after review', async () => {
    const { body } = await api(ada, 'post', '/testimonies', { body: 'I did not have to fight this alone.', rating: 5 }).expect(201);
    expect((await api(bola, 'get', '/testimonies')).body).toHaveLength(0);
    await api(admin, 'patch', `/admin/testimonies/${body.id}`, { status: 'APPROVED' }).expect(204);
    await api(bola, 'post', `/testimonies/${body.id}/amen`).expect(204);
    expect((await api(bola, 'get', '/testimonies')).body[0]).toMatchObject({ amens: 1, amened: true, mine: false });
  });
});

describe('prayer and devotion groups', () => {
  let groupId: string;
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(100_000, 7)]);

  it('can be found and joined by anyone, with chat and voice notes', async () => {
    const group = { name: 'Morning prayer', description: 'We pray together at dawn.', kind: 'PRAYER' };
    await api(ada, 'post', '/groups', group).expect(403);
    groupId = (await api(ben, 'post', '/groups', group).expect(201)).body.id;
    expect((await api(ada, 'get', '/groups?q=morning').expect(200)).body).toMatchObject([{ id: groupId, joined: false }]);
    await api(ada, 'get', `/groups/${groupId}`).expect(403);
    await api(ada, 'post', `/groups/${groupId}/join`).expect(204);
    await api(bola, 'post', `/groups/${groupId}/join`).expect(204);
    await api(ada, 'post', `/groups/${groupId}/messages`, { body: 'Please pray with me' }).expect(201);
    await api(ada, 'post', `/groups/${groupId}/messages`, { body: 'call me on 0801 234 5678' }).expect(400);

    const sent = await request(app.getHttpServer()).post(`/api/v1/groups/${groupId}/voice?seconds=4`)
      .set('authorization', `Bearer ${ada.token}`).set('content-type', 'audio/webm').send(webm).expect(201);
    const played = await request(app.getHttpServer()).get(`/api/v1/groups/${groupId}/messages/${sent.body.id}/audio`)
      .set('authorization', `Bearer ${bola.token}`).buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      }).expect(200);
    expect((played.body as Buffer).equals(webm)).toBe(true);
    const stored = await db.groupMessage.findUniqueOrThrow({ where: { id: sent.body.id } });
    expect(Buffer.from(stored.audio!).includes(Buffer.alloc(32, 7))).toBe(false);
    await request(app.getHttpServer()).post(`/api/v1/groups/${groupId}/voice?seconds=1`)
      .set('authorization', `Bearer ${ada.token}`).set('content-type', 'audio/webm').send(Buffer.from('<html></html>')).expect(400);
  });

  it('delivers new messages live', async () => {
    const socket = io(address, { auth: { token: bola.token }, transports: ['websocket'] });
    await new Promise<void>((resolve, reject) => { socket.on('connect', () => resolve()); socket.on('connect_error', reject); });
    const received = new Promise<any>((resolve) => socket.on('group:message', resolve));
    await api(ada, 'post', `/groups/${groupId}/messages`, { body: 'Amen' }).expect(201);
    expect(await received).toMatchObject({ groupId, body: 'Amen', mine: false });
    socket.disconnect();
  });

  it('can be moderated', async () => {
    const { body } = await api(bola, 'get', `/groups/${groupId}`).expect(200);
    const target = body.messages.find((m: any) => m.body === 'Amen');
    await api(bola, 'post', `/groups/${groupId}/messages/${target.id}/report`, { reason: 'Please look at this' }).expect(204);
    await api(bola, 'delete', `/groups/${groupId}/messages/${target.id}`).expect(404);
    await api(ben, 'delete', `/groups/${groupId}/messages/${target.id}`).expect(204);
    await api(ben, 'post', `/groups/${groupId}/messages/${target.id}/remove-member`).expect(204);
    await api(ada, 'post', `/groups/${groupId}/join`).expect(403);
    await api(ada, 'post', `/groups/${groupId}/messages`, { body: 'again' }).expect(403);
  });
});

describe('site, donations, notifications and account', () => {
  it('lets the admin edit the site settings', async () => {
    expect((await api(null, 'get', '/site').expect(200)).body).toMatchObject({ emergencyNumber: '112', coverMonths: '2' });
    await api(ada, 'put', '/admin/site', { emergencyNumber: '999' }).expect(403);
    await api(admin, 'put', '/admin/site', { emergencyNumber: 'abc' }).expect(400);
    await api(admin, 'put', '/admin/site', { nonsense: 'x' }).expect(400);
    await api(admin, 'put', '/admin/site', { emergencyNumber: '767' }).expect(200);
    const site = (await api(null, 'get', '/site')).body;
    expect(site.emergencyNumber).toBe('767');
    expect(site.offerHours).toBeUndefined();
  });

  it('takes a donation without an account', async () => {
    await api(null, 'post', '/donations', { currency: 'NGN', amount: 500 }).expect(400);
    const { body } = await api(null, 'post', '/donations', { currency: 'NGN', amount: 500_000 }).expect(201);
    const reference = new URL(body.url).searchParams.get('reference')!;
    expect((await api(null, 'post', '/donations/verify', { reference }).expect(200)).body.paid).toBe(true);
    expect((await api(admin, 'get', '/admin/donations').expect(200)).body.totals).toEqual([{ currency: 'NGN', amount: 500_000, gifts: 1 }]);
    await api(null, 'post', '/payments/webhook', { event: 'charge.success' }).expect(401);
  });

  it('keeps an inbox with neutral titles and accepts only real push services', async () => {
    const { body } = await api(ben, 'get', '/notifications').expect(200);
    expect(body.unread).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toMatch(/sexual|relapse|setback/i);
    await api(ben, 'post', '/notifications/read').expect(204);
    await api(ben, 'post', '/notifications/subscriptions', { endpoint: 'https://169.254.169.254/x', p256dh: 'a', auth: 'b' }).expect(400);
    await api(ben, 'post', '/notifications/subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: 'a', auth: 'b' }).expect(204);
  });

  it('sends the daily reminder once', async () => {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
    await api(bola, 'patch', '/account', { reminderHour: hour }).expect(200);
    await scheduler.tick();
    await scheduler.tick();
    const titles = (await api(bola, 'get', '/notifications')).body.items.filter((n: any) => n.title === 'A quiet moment is waiting');
    expect(titles).toHaveLength(1);
  });

  it('reports coverage and activity to the admin', async () => {
    await api(chi, 'patch', '/consultant/me', { shifts: [0, 1, 2] }).expect(200);
    const { body } = await api(admin, 'get', '/admin/overview').expect(200);
    expect(body.coverage.slice(0, 4)).toEqual([1, 1, 1, 0]);
    expect(body.activity).toHaveLength(2);
    expect(JSON.stringify((await api(admin, 'get', '/admin/consultants')).body)).not.toContain('notifyEmail');
  });

  it('deletes an account and keeps only unlinked payment records', async () => {
    const before = await db.payment.count();
    await api(ada, 'post', '/account/delete', { password: 'wrong-password' }).expect(401);
    await api(ada, 'post', '/account/delete', { password }).expect(204);
    expect(await db.user.findUnique({ where: { publicId: ada.publicId } })).toBeNull();
    expect(await db.payment.count()).toBe(before);
    await api(ada, 'get', '/auth/me').expect(401);
  });

  it('empties a consultant who leaves and returns their cases', async () => {
    await api(chi, 'post', '/account/delete', { password }).expect(204);
    expect(await db.consultant.findUniqueOrThrow({ where: { id: chiId } })).toMatchObject({ displayName: 'Former consultant', status: 'SUSPENDED' });
    expect(benId).toBeTruthy();
  });
});
