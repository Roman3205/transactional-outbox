ALTER TYPE "OrderStatus" ADD VALUE 'paid';
ALTER TYPE "OrderStatus" ADD VALUE 'shipped';
ALTER TYPE "OrderStatus" ADD VALUE 'delivered';

ALTER TABLE "orders" ADD COLUMN "cancel_reason" TEXT;

CREATE TABLE "order_items" (
    "order_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "price" INTEGER NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("order_id","product_id")
);

INSERT INTO "order_items" ("order_id", "product_id", "quantity", "price")
SELECT o."id", r."productId", SUM(r."quantity"), MAX(r."price")
  FROM "orders" o, jsonb_to_recordset(o."items") AS r("productId" text, "quantity" int, "price" int)
 GROUP BY o."id", r."productId";

ALTER TABLE "orders" DROP COLUMN "items";

CREATE INDEX "order_items_product_id_idx" ON "order_items"("product_id");
CREATE INDEX "orders_user_id_created_at_idx" ON "orders"("user_id", "created_at");
CREATE INDEX "orders_status_created_at_idx" ON "orders"("status", "created_at");

ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints (written by hand: Prisma does not generate them) - the last line of defence
ALTER TABLE "products"
  ADD CONSTRAINT "products_price_check" CHECK ("price" >= 0),
  ADD CONSTRAINT "products_in_stock_check" CHECK ("in_stock" >= 0),
  ADD CONSTRAINT "products_reserved_check" CHECK ("reserved" >= 0 AND "reserved" <= "in_stock");
ALTER TABLE "order_items"
  ADD CONSTRAINT "order_items_quantity_check" CHECK ("quantity" > 0),
  ADD CONSTRAINT "order_items_price_check" CHECK ("price" >= 0);
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_total_check" CHECK ("total" >= 0);
