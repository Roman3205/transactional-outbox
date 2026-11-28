import { Injectable, Logger } from '@nestjs/common';
import { NonRetryableMessageError } from '@nestjs/outbox';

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

  async send(mail: Mail, opts: { signal: AbortSignal }) {
    opts.signal.throwIfAborted();
    if (!EMAIL.test(mail.to)) throw new NonRetryableMessageError(`Invalid recipient "${mail.to}"`);
    this.logger.log(`mail to=${mail.to} subject="${mail.subject}" text="${mail.text}" key=${mail.idempotencyKey}`);
  }
}
