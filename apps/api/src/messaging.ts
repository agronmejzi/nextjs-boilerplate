/**
 * Message provider adapter (requirement 18). Only the sandbox driver exists:
 * nothing leaves this system. A real email / WhatsApp Business / SMS driver
 * implements the same interface once credentials and approved templates exist.
 */
import { randomUUID } from 'node:crypto';

export type OutboundChannel = 'email' | 'whatsapp' | 'sms';

export interface OutboundMessage {
  channel: OutboundChannel;
  to: string;
  subject: string;
  body: string;
  whatsappTemplate?: string | null;
  /** Stable per notification so a provider can drop duplicates. */
  idempotencyKey: string;
}

export type SendResult =
  | { ok: true; providerMessageId: string; costCents: number }
  | { ok: false; transient: boolean; error: string };

export interface MessagingProvider {
  readonly name: string;
  readonly simulated: boolean;
  send(msg: OutboundMessage): Promise<SendResult>;
}

/** Sandbox estimates per message, in euro cents. Illustrative, not provider prices. */
export const SANDBOX_COST_CENTS: Record<OutboundChannel, number> = { email: 0, whatsapp: 2, sms: 5 };

/**
 * Deterministic sandbox. Addresses ending in "@bounce.test" fail permanently
 * (bad mailbox); tests can queue transient failures for an address.
 */
export class SandboxProvider implements MessagingProvider {
  readonly name = 'sandbox';
  readonly simulated = true;
  private readonly transient = new Map<string, number>();
  readonly sent: OutboundMessage[] = [];

  failNext(address: string, times = 1) {
    this.transient.set(address, (this.transient.get(address) ?? 0) + times);
  }

  clearFailures() {
    this.transient.clear();
  }

  async send(msg: OutboundMessage): Promise<SendResult> {
    if (msg.channel === 'email' && msg.to.toLowerCase().endsWith('@bounce.test')) {
      return { ok: false, transient: false, error: 'Mailbox does not exist (sandbox)' };
    }
    const left = this.transient.get(msg.to) ?? 0;
    if (left > 0) {
      this.transient.set(msg.to, left - 1);
      return { ok: false, transient: true, error: 'Provider temporarily unavailable (sandbox)' };
    }
    this.sent.push(msg);
    return { ok: true, providerMessageId: `sbx_${randomUUID()}`, costCents: SANDBOX_COST_CENTS[msg.channel] };
  }
}
