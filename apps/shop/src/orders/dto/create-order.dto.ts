import { Type } from 'class-transformer';
import { ArrayMinSize, ArrayUnique, IsInt, IsString, Min, ValidateNested } from 'class-validator';

class CreateOrderItemDto {
  @IsString() productId: string;
  @IsInt() @Min(1) quantity: number;
}

export class CreateOrderDto {
  @ValidateNested({ each: true }) @Type(() => CreateOrderItemDto) @ArrayMinSize(1)
  @ArrayUnique((i: CreateOrderItemDto) => i.productId) // one line per product
  items: CreateOrderItemDto[];
}