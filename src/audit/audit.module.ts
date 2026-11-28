import { Module } from '@nestjs/common';
import { OrderAuditHandler } from './order-audit.handler.js';

@Module({ providers: [OrderAuditHandler] })
export class AuditModule {}