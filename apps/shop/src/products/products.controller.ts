import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { Idempotent } from '@nestjs/idempotency';
import { AdminGuard } from '@shop/guards/admin.guard.js';
import { ProductsService } from './products.service.js';
import { RestockDto } from './dto/restock.dto.js';
import { Resilience } from '@nestjs/resilience';

@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  @Resilience('reads')
  list() {
    return this.products.list();
  }

  @Get(':id')
  @Resilience('reads')
  get(@Param('id') id: string) {
    return this.products.get(id);
  }

  @Post(':id/restock')
  @HttpCode(200)
  @UseGuards(AdminGuard)
  @Idempotent({ required: true })
  restock(@Param('id') id: string, @Body() dto: RestockDto) {
    return this.products.restock(id, dto.quantity);
  }
}
