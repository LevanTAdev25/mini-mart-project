-- CreateTable: roles
CREATE TABLE "roles" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(30) NOT NULL,
    "description" VARCHAR(200),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "roles_name_key" ON "roles"("name");

-- Seed default roles before migrating users.role -> users.role_id
INSERT INTO "roles" ("name", "description") VALUES
    ('ADMIN', 'Giám đốc / Quản trị viên'),
    ('MANAGER', 'Quản lý cửa hàng'),
    ('CASHIER', 'Thu ngân')
ON CONFLICT ("name") DO NOTHING;

-- Migrate users.role enum column to users.role_id foreign key without data loss
ALTER TABLE "users" ADD COLUMN "role_id" INTEGER;

UPDATE "users" u
SET "role_id" = r."id"
FROM "roles" r
WHERE r."name" = u."role"::text;

ALTER TABLE "users" ALTER COLUMN "role_id" SET NOT NULL;
ALTER TABLE "users" DROP COLUMN "role";
DROP TYPE "user_role";

-- CreateIndex
CREATE INDEX "users_role_id" ON "users"("role_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable: shifts (approval & force-close tracking)
ALTER TABLE "shifts"
    ADD COLUMN "closed_by" INTEGER,
    ADD COLUMN "approved_by" INTEGER,
    ADD COLUMN "approved_at" TIMESTAMPTZ,
    ADD COLUMN "approval_note" TEXT;

-- AddForeignKey
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_closed_by_fkey" FOREIGN KEY ("closed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: orders (discount reason & refund tracking)
ALTER TABLE "orders"
    ADD COLUMN "discount_reason" TEXT,
    ADD COLUMN "refund_method" VARCHAR(20),
    ADD COLUMN "refund_shift_id" INTEGER,
    ADD COLUMN "refunded_by" INTEGER,
    ADD COLUMN "refunded_at" TIMESTAMPTZ;

-- CreateIndex
CREATE INDEX "orders_refund_shift_id" ON "orders"("refund_shift_id");
CREATE INDEX "orders_status_idx" ON "orders"("status");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_refund_shift_id_fkey" FOREIGN KEY ("refund_shift_id") REFERENCES "shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_refunded_by_fkey" FOREIGN KEY ("refunded_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Deduplicate legacy duplicate (product_id, batch_code) rows while preserving all batches & FKs
WITH ranked AS (
    SELECT "id",
           ROW_NUMBER() OVER (PARTITION BY "product_id", "batch_code" ORDER BY "id" ASC) AS rn
    FROM "inventory_batches"
)
UPDATE "inventory_batches" b
SET "batch_code" = LEFT(b."batch_code", 50 - LENGTH('-' || b."id"::text)) || '-' || b."id"::text
FROM ranked r
WHERE b."id" = r."id" AND r.rn > 1;

-- CreateIndex: unique batch_code per product
CREATE UNIQUE INDEX "inventory_batches_product_batch_code_key" ON "inventory_batches"("product_id", "batch_code");
