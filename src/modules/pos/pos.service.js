const pool = require('../../config/db');
const { allocateFEFO } = require('../../utils/fefo');

async function checkout({ cashierId, shiftId, items, payments, idempotencyKey }) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1) Khóa shift đang mở của chính thu ngân
        const shiftQ = await client.query(
            `SELECT id FROM shifts WHERE id=$1 AND cashier_id=$2 AND status='OPEN' FOR UPDATE`,
            [shiftId, cashierId]
        );
        if (shiftQ.rowCount === 0) {
            const err = new Error('Shift not open or not yours');
            err.status = 400;
            throw err;
        }

        // 2) Lấy thông tin product_units + product (giá, hệ số quy đổi)
        const unitIds = items.map((i) => i.unit_id);
        const unitsQ = await client.query(
            `SELECT pu.id AS unit_id, pu.product_id, pu.conversion_rate, pu.price
         FROM product_units pu WHERE pu.id = ANY($1)`,
            [unitIds]
        );
        const unitMap = new Map(unitsQ.rows.map((r) => [r.unit_id, r]));

        // 3) Với từng item: khóa các lô theo FEFO rồi phân bổ
        const orderItems = [];
        const stockUpdates = []; // {batchId, take, before, after}
        let subtotal = 0;

        for (const item of items) {
            const unit = unitMap.get(item.unit_id);
            if (!unit) {
                const err = new Error(`Unit ${item.unit_id} not found`);
                err.status = 400;
                throw err;
            }
            const baseQty = item.qty * unit.conversion_rate;
            const lineTotal = Number(unit.price) * item.qty;
            subtotal += lineTotal;

            // Khóa lô (pessimistic lock) – sắp theo expiry_date
            const batchesQ = await client.query(
                `SELECT id, remaining_qty, import_price, expiry_date
           FROM inventory_batches
          WHERE product_id=$1
            AND remaining_qty > 0
            AND status='ACTIVE'
            AND (expiry_date IS NULL OR expiry_date > NOW())
          ORDER BY expiry_date ASC NULLS LAST, id ASC
          FOR UPDATE`,
                [unit.product_id]
            );
            const { allocations } = allocateFEFO(batchesQ.rows, baseQty);

            for (const a of allocations) {
                stockUpdates.push({
                    batchId: a.batch_id,
                    take: a.take,
                    before: null, // điền sau khi đọc
                    after: null,
                });
            }

            orderItems.push({
                product_id: unit.product_id,
                unit_id: unit.unit_id,
                qty: item.qty,
                unit_price: unit.price,
                base_qty: baseQty,
                line_total: lineTotal,
                allocations,
            });
        }

        // 4) Áp dụng cập nhật tồn + ghi stock_movements
        for (const item of orderItems) {
            for (const a of item.allocations) {
                const upd = await client.query(
                    `UPDATE inventory_batches
              SET remaining_qty = remaining_qty - $1
            WHERE id=$2
            RETURNING remaining_qty + $1 AS before_qty, remaining_qty AS after_qty`,
                    [a.take, a.batch_id]
                );
                const { before_qty, after_qty } = upd.rows[0];
                await client.query(
                    `INSERT INTO stock_movements
             (product_id, batch_id, type, qty_change, before_qty, after_qty,
              reference_type, created_by)
           VALUES ($1,$2,'SALE',$3,$4,$5,'ORDER',$6)`,
                    [item.product_id, a.batch_id, -a.take, before_qty, after_qty, cashierId]
                );
            }
        }

        // 5) Tính total (tạm thời = subtotal; phần voucher/points làm ở GĐ3)
        const discountTotal = 0;
        const total = subtotal - discountTotal;

        // 6) Tạo order + order_items
        const orderCode = 'ORD' + Date.now();
        const orderQ = await client.query(
            `INSERT INTO orders(order_code, cashier_id, shift_id, subtotal, discount_total, total)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
            [orderCode, cashierId, shiftId, subtotal.toFixed(2), discountTotal.toFixed(2), total.toFixed(2)]
        );
        const orderId = orderQ.rows[0].id;

        for (const it of orderItems) {
            await client.query(
                `INSERT INTO order_items(order_id, product_id, unit_id, qty, unit_price, base_qty, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                [orderId, it.product_id, it.unit_id, it.qty, it.unit_price, it.base_qty, it.line_total.toFixed(2)]
            );
        }

        // 7) Payments
        for (const p of payments) {
            await client.query(
                `INSERT INTO payments(order_id, method, amount) VALUES ($1,$2,$3)`,
                [orderId, p.method, p.amount.toFixed(2)]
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