import { Global, Module } from '@nestjs/common';
import { ShopPrismaService } from './shop-prisma.service.js';

@Global()
@Module({ providers: [ShopPrismaService], exports: [ShopPrismaService] })
export class ShopPrismaModule {}
