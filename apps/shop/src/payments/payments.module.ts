import { Module } from '@nestjs/common';
import { PaymentGateway } from './payment-gateway.service.js';
import { RefundHandler } from './refund.handler.js';

@Module({ providers: [PaymentGateway, RefundHandler], exports: [PaymentGateway] })
export class PaymentsModule {}
