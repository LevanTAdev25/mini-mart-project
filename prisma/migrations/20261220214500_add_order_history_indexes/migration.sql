-- CreateIndex
CREATE INDEX "orders_history_idx" ON "orders"("created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "orders_cashier_history_idx" ON "orders"("cashier_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "order_items_order_id" ON "order_items"("order_id");
