import { Injectable, Logger } from '@nestjs/common';
import { NonRetryableMessageError } from '@nestjs/outbox';
import { ResiliencePolicy, ResilienceService } from '@nestjs/resilience';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  idempotencyKey: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private readonly policy: ResiliencePolicy;

  constructor(resilience: ResilienceService) {
    this.policy = resilience.preset('mail');
  }

  send(mail: Mail, opts: { signal: AbortSignal }) {
    return this.policy.execute(
      async ({ signal }) => {
        signal.throwIfAborted();
        if (!EMAIL.test(mail.to)) throw new NonRetryableMessageError(`Invalid recipient "${mail.to}"`);
        this.logger.log(`mail to=${mail.to} subject="${mail.subject}" text="${mail.text}" key=${mail.idempotencyKey}`);
      },
      { signal: opts.signal, source: 'mail' },
    );
  }
}