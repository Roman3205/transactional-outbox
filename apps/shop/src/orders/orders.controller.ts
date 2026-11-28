import { Body, Controller, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { Idempotent } from '@nestjs/idempotency';
import { AdminGuard } from '@shop/guards/admin.guard.js';
import { OrdersService } from './orders.service.js';
import { CreateOrderDto } from './dto/create-order.dto.js';

@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get(':id')
  get(@Param('id') id: string) {
    return this.orders.getOrder(id);
  }

  @Post()
  @Idempotent({ required: true })
  place(@Body() dto: CreateOrderDto) {
    return this.orders.placeOrder(dto);
  }

  @Post(':id/pay')
  @HttpCode(200)
  @Idempotent({ required: true })
  pay(@Param('id') id: string) {
    return this.orders.payOrder(id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Idempotent()
  cancel(@Param('id') id: string) {
    return this.orders.cancelOrder(id);
  }

  @Post(':id/ship')
  @HttpCode(200)
  @UseGuards(AdminGuard)
  @Idempotent()
  ship(@Param('id') id: string) {
    return this.orders.shipOrder(id);
  }

  @Post(':id/deliver')
  @HttpCode(200)
  @UseGuards(AdminGuard)
  @Idempotent()
  deliver(@Param('id') id: string) {
    return this.orders.deliverOrder(id);
  }
}
