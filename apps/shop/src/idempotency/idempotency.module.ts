import { Module } from '@nestjs/common';
import { IdempotencyModule } from '@nestjs/idempotency';
import { PrismaIdempotencyStore } from './prisma-idempotency.store.js';

@Module({
  imports: [
    IdempotencyModule.forRoot({
      scope: false, // no users in this project: one key namespace for everybody
      ttl: '12h',
    }),
  ],
  providers: [PrismaIdempotencyStore],
})
export class AppIdempotencyModule {}
