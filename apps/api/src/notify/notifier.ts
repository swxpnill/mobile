import type { FastifyBaseLogger } from 'fastify';

/** The WhatsApp templates (B4 Ruling 9; spec §13 open item 11 will change them). */
export type WhatsAppTemplate = 'order_created' | 'truck_dispatched' | 'order_closed' | 'broker_payment';

export interface WhatsAppMessage {
  to: string;
  template: WhatsAppTemplate;
  vars: Record<string, string | number>;
}

/** The WhatsApp seam. Only `LogNotifier` exists until a provider is chosen (open item 11). */
export interface Notifier {
  send(m: WhatsAppMessage): Promise<void>;
}

/** Logs `{ to, template, vars }` at info with `channel: 'whatsapp'`. */
export class LogNotifier implements Notifier {
  constructor(private readonly log: Pick<FastifyBaseLogger, 'info'>) {}

  async send(m: WhatsAppMessage): Promise<void> {
    this.log.info({ channel: 'whatsapp', to: m.to, template: m.template, vars: m.vars }, 'whatsapp (log only)');
  }
}
