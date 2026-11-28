import { NonRetryableMessageError } from '@nestjs/outbox';

export function assertPayload(payload: unknown, version: number, fields: readonly string[]): void {
  if (typeof payload !== 'object' || payload === null) {
    throw new NonRetryableMessageError('Payload is not an object');
  }
  const p = payload as Record<string, unknown>;
  if (p.v !== version) {
    throw new NonRetryableMessageError(`Unsupported payload version ${String(p.v)}, expected ${version}`);
  }
  const missing = fields.filter((field) => p[field] === undefined || p[field] === null);
  if (missing.length > 0) throw new NonRetryableMessageError(`Payload is missing: ${missing.join(', ')}`);
}
