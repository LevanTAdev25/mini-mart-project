ALTER TABLE "payments"
    ADD COLUMN "status" VARCHAR(20) NOT NULL DEFAULT 'PAID',
    ADD COLUMN "payment_code" VARCHAR(40),
    ADD COLUMN "provider_tx_id" VARCHAR(100),
    ADD COLUMN "expires_at" TIMESTAMPTZ,
    ADD COLUMN "paid_at" TIMESTAMPTZ;

CREATE UNIQUE INDEX "payments_payment_code_key" ON "payments"("payment_code");
CREATE UNIQUE INDEX "payments_provider_tx_id_key" ON "payments"("provider_tx_id");
CREATE INDEX "payments_status_expires_at_idx" ON "payments"("status", "expires_at");
