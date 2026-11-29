import { Body, Controller, Get, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { Idempotent } from '@nestjs/idempotency';
import { AdminGuard } from '@shop/guards/admin.guard.js';
import { OrdersService } from './orders.service.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { Resilience } from '@nestjs/resilience';

@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get(':id')
  @Resilience('reads')
  get(@Param('id') id: string) {
    return this.orders.getOrder(id);
  }

  @Post()
  @Resilience('orders-write')
  @Idempotent({ required: true })
  place(@Body() dto: CreateOrderDto) {
    return this.orders.placeOrder(dto);
  }

  @Post(':id/pay')
  @HttpCode(200)
  @Idempotent({ required: true, storeIf: (status) => status < 500 && status !== 202 })
  pay(@Param('id') id: string, @Headers('idempotency-key') key: string) {
    return this.orders.payOrder(id, key);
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
    return this.orders.transitions.ship(id);
  }

  @Post(':id/deliver')
  @HttpCode(200)
  @UseGuards(AdminGuard)
  @Idempotent()
  deliver(@Param('id') id: string) {
    return this.orders.transitions.deliver(id);
  }
}
