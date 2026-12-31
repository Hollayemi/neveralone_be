import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { env } from '../config/env.js';

@Injectable()
export class PaystackService {
  private readonly logger = new Logger('Paystack');

  // Without a key, development pretends every payment succeeded. Production never does.
  get simulated() {
    return !env.paystackKey && !env.isProduction;
  }

  async initialize(input: { email: string; amount: number; currency: string; reference: string; callback_url: string }) {
    if (this.simulated) return input.callback_url;
    return (await this.call('/transaction/initialize', input)).authorization_url as string;
  }

  // Trusts only the provider's own answer, never the browser or the webhook body.
  async succeeded(payment: { reference: string; currency: string; amount: number }) {
    if (this.simulated) return true;
    const data = await this.call(`/transaction/verify/${encodeURIComponent(payment.reference)}`);
    return data.status === 'success' && data.currency === payment.currency && Number(data.amount) >= payment.amount;
  }

  // For the administrator: says in plain words whether payments can work, and why not.
  async check() {
    const key = env.paystackKey;
    if (!key) {
      return this.simulated
        ? { mode: 'simulated', ok: true, message: 'No secret key is set, so payments are pretend and no money moves.' }
        : { mode: 'unset', ok: false, message: 'PAYSTACK_SECRET_KEY is not set, so nobody can pay.' };
    }
    const mode = key.startsWith('sk_live_') ? 'live' : 'test';
    try {
      await this.request('/transaction?perPage=1');
      return { mode, ok: true, message: `Paystack accepted the ${mode} secret key.` };
    } catch (error) {
      return { mode, ok: false, message: (error as Error).message };
    }
  }

  private async call(path: string, body?: object) {
    if (!env.paystackKey) throw new ServiceUnavailableException('Payments are not set up yet');
    try {
      return await this.request(path, body);
    } catch (error) {
      const reason = (error as Error).message;
      this.logger.error(`${path.split('/')[2] ?? path}: ${reason}`);
      // Payers do not need our setup details. Whoever is developing does.
      throw new ServiceUnavailableException(env.isProduction ? 'Payment is not available right now. Please try again later.' : reason);
    }
  }

  private async request(path: string, body?: object) {
    if (env.paystackKey.startsWith('pk_')) {
      throw new Error('PAYSTACK_SECRET_KEY holds a public key (pk_). Use the secret key, which starts with sk_.');
    }
    const res = await fetch(`${env.paystackUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${env.paystackKey}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    }).catch((error: Error & { cause?: { code?: string } }) => {
      throw new Error(`Could not reach Paystack (${error.cause?.code ?? error.name}). Check the server's internet connection.`);
    });
    const answer = (await res.json().catch(() => ({}))) as { message?: string; data?: Record<string, unknown> };
    if (!res.ok) throw new Error(`Paystack refused the request (${res.status}): ${answer.message ?? 'no reason given'}`);
    return answer.data ?? {};
  }
}
