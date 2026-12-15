// src/modules/inventory/inventory.service.js
const pool = require('../../config/db');

const sellableBatchCondition = `remaining_qty > 0 AND status='ACTIVE'
    AND (expiry_date IS NULL OR expiry_date > CURRENT_DATE)`;

async function importBatch({ productId, batchCode, importPrice, mfgDate, expDate, qty, userId }) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const b = await client.query(
            `INSERT INTO inventory_batches
        (batch_code, product_id, import_price, manufacturing_date, expiry_date, initial_qty, remaining_qty)
       SELECT $1,id,$3,$4,$5,$6,$6 FROM products WHERE id=$2 AND is_active=TRUE
       RETURNING id`,
            [batchCode, productId, importPrice.toFixed(2), mfgDate, expDate, qty]
        );
        if (b.rowCount === 0) {
            throw Object.assign(new Error('Không tìm thấy sản phẩm đang kinh doanh.'), { status: 404 });
        }
        const batchId = b.rows[0].id;
        await client.query(
            `INSERT INTO stock_movements
        (product_id, batch_id, type, qty_change, before_qty, after_qty, reference_type, reference_id, created_by)
       VALUES ($1,$2,'IMPORT',$3,0,$3,'BATCH',$4,$5)`,
            [productId, batchId, qty, batchId, userId]
        );
        await client.query('COMMIT');
        return { batchId };
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}
module.exports = { importBatch, sellableBatchCondition };
