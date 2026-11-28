import { Module } from '@nestjs/common';
import { AnalyticsPrismaService } from './analytics-prisma.service.js';

@Module({ providers: [AnalyticsPrismaService], exports: [AnalyticsPrismaService] })
export class AnalyticsPrismaModule {}
