import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { env } from '../config/env.js';

@Injectable()
export class PaystackService {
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

  async refund(reference: string) {
    if (!this.simulated) await this.call('/refund', { transaction: reference });
  }

  private async call(path: string, body?: object) {
    if (!env.paystackKey) throw new ServiceUnavailableException('Payments are not set up yet');
    const res = await fetch(`https://api.paystack.co${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${env.paystackKey}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    }).catch(() => undefined);
    if (!res?.ok) throw new ServiceUnavailableException('The payment provider did not respond');
    return ((await res.json()) as { data: Record<string, unknown> }).data;
  }
}
