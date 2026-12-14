const { createHash, randomBytes } = require('node:crypto');
const pool = require('../../config/db');
const { allocateFEFO } = require('../../utils/fefo');
const { fromCents, maxCents, toCents, toMoney } = require('../../utils/money');

async function checkout({ cashierId, shiftId, items, payments, idempotencyKey }) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        let fingerprint = null;
        if (idempotencyKey) {
            fingerprint = createHash('sha256')
                .update(JSON.stringify({ shiftId, items, payments }))
                .digest('hex');

            // Check for a completed sale after any concurrent request with this key commits.
            await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [cashierId, idempotencyKey]);
            const { rows: [order] } = await client.query(
                `SELECT id, order_code, total, checkout_fingerprint
                 FROM orders WHERE cashier_id=$1 AND idempotency_key=$2`,
                [cashierId, idempotencyKey]
            );
            if (order) {
                if (order.checkout_fingerprint !== fingerprint) {
                    throw Object.assign(new Error('Idempotency-Key đã được dùng cho dữ liệu thanh toán khác.'), { status: 409 });
                }
                await client.query('COMMIT');
                return { orderId: order.id, orderCode: order.order_code, total: Number(order.total) };
            }
        }

        const shift = await client.query(
            `SELECT id FROM shifts WHERE id=$1 AND cashier_id=$2 AND status='OPEN' FOR UPDATE`,
            [shiftId, cashierId]
        );
        if (shift.rowCount === 0) {
            throw Object.assign(new Error('Ca này không mở hoặc không thuộc tài khoản của bạn.'), { status: 400 });
        }

        const { rows: units } = await client.query(
            `SELECT u.id, u.product_id, u.conversion_rate, u.price
             FROM product_units u JOIN products p ON p.id=u.product_id
             WHERE u.id = ANY($1::int[]) AND p.is_active=TRUE`,
            [items.map((item) => item.unit_id)]
        );
        const unitMap = new Map(units.map((unit) => [unit.id, unit]));
        let totalCents = 0;
        const lines = items.map((item) => {
            const unit = unitMap.get(item.unit_id);
            if (!unit) {
                throw Object.assign(new Error(`Không tìm thấy đơn vị bán có mã ${item.unit_id}.`), { status: 400 });
            }
            const baseQty = item.qty * unit.conversion_rate;
            if (baseQty < 1 || baseQty > 2147483647) {
                throw Object.assign(new Error('Số lượng quy đổi sang đơn vị cơ sở vượt giới hạn cho phép.'), { status: 400 });
            }
            const lineCents = toCents(unit.price) * item.qty;
            totalCents += lineCents;
            if (totalCents > maxCents) {
                throw Object.assign(new Error('Tổng tiền đơn hàng vượt giới hạn cho phép.'), { status: 400 });
            }
            return { unit, qty: item.qty, baseQty, lineCents };
        });

        const paymentCents = payments.reduce((sum, payment) => sum + toCents(payment.amount), 0);
        if (paymentCents !== totalCents) {
            throw Object.assign(new Error('Tổng số tiền thanh toán phải bằng tổng tiền đơn hàng.'), { status: 400 });
        }

        // Acquire locks in the same order across checkouts, regardless of cart order.
        const { rows: batches } = await client.query(
            `SELECT id, product_id, remaining_qty, import_price, expiry_date
             FROM inventory_batches
             WHERE product_id = ANY($1::int[])
               AND remaining_qty > 0 AND status='ACTIVE'
               AND (expiry_date IS NULL OR expiry_date > CURRENT_DATE)
             ORDER BY product_id, expiry_date ASC NULLS LAST, id
             FOR UPDATE`,
            [lines.map(({ unit }) => unit.product_id)]
        );
        const batchesByProduct = new Map();
        for (const batch of batches) {
            if (!batchesByProduct.has(batch.product_id)) batchesByProduct.set(batch.product_id, []);
            batchesByProduct.get(batch.product_id).push(batch);
        }
        const batchesById = new Map(batches.map((batch) => [batch.id, batch]));
        const movements = [];
        for (const { unit, baseQty } of lines) {
            const { allocations } = allocateFEFO(batchesByProduct.get(unit.product_id) || [], baseQty);
            for (const { batch_id, take } of allocations) {
                const batch = batchesById.get(batch_id);
                const before = batch.remaining_qty;
                batch.remaining_qty -= take;
                movements.push({ batch, take, before, after: batch.remaining_qty });
            }
        }

        const total = fromCents(totalCents);
        const orderCode = 'ORD' + randomBytes(12).toString('hex');
        const { rows: [{ id: orderId }] } = await client.query(
            `INSERT INTO orders(order_code, cashier_id, shift_id, subtotal, total, idempotency_key, checkout_fingerprint)
             VALUES ($1,$2,$3,$4,$4,$5,$6) RETURNING id`,
            [orderCode, cashierId, shiftId, toMoney(total), idempotencyKey, fingerprint]
        );

        for (const { unit, qty, baseQty, lineCents } of lines) {
            await client.query(
                `INSERT INTO order_items(order_id, product_id, unit_id, qty, unit_price, base_qty, line_total)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                [orderId, unit.product_id, unit.id, qty, unit.price, baseQty, toMoney(fromCents(lineCents))]
            );
        }

        for (const { batch, take, before, after } of movements) {
            await client.query('UPDATE inventory_batches SET remaining_qty=$1 WHERE id=$2', [after, batch.id]);
            await client.query(
                `INSERT INTO stock_movements
                 (product_id, batch_id, type, qty_change, before_qty, after_qty, reference_type, reference_id, created_by, unit_cost)
                 VALUES ($1,$2,'SALE',$3,$4,$5,'ORDER',$6,$7,$8)`,
                [batch.product_id, batch.id, -take, before, after, orderId, cashierId, batch.import_price]
            );
        }

        for (const { method, amount } of payments) {
            await client.query(
                'INSERT INTO payments(order_id, method, amount) VALUES ($1,$2,$3)',
                [orderId, method, toMoney(amount)]
            );
        }

        await client.query('COMMIT');
        return { orderId, orderCode, total };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

module.exports = { checkout };
