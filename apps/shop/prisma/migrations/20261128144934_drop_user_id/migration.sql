DROP INDEX "orders_user_id_created_at_idx";

ALTER TABLE "orders" DROP COLUMN "user_id";
