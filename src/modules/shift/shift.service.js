// src/modules/shifts/shift.service.js
const pool = require('../../config/db');
const { toNum } = require('../../utils/money');

async function openShift(cashierId, openingCash) {
    try {
        const { rows } = await pool.query(
            `INSERT INTO shifts(cashier_id, opening_cash) VALUES ($1,$2) RETURNING id`,
            [cashierId, openingCash.toFixed(2)]
        );
        return { shiftId: rows[0].id };
    } catch (e) {
        if (e.code === '23505') {
            const err = new Error('Bạn đang có ca mở, không thể mở thêm');
            err.status = 409;
            throw err;
        }
        throw e;
    }
}

async function closeShift({ shiftId, cashierId, actualCash, note }) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const s = await client.query(
            `SELECT * FROM shifts WHERE id=$1 AND cashier_id=$2 AND status='OPEN' FOR UPDATE`,
            [shiftId, cashierId]
        );
        if (s.rowCount === 0) {
            const err = new Error('Ca không hợp lệ');
            err.status = 400;
            throw err;
        }
        const shift = s.rows[0];

        // Doanh thu tiền mặt trong ca
        const rev = await client.query(
            `SELECT COALESCE(SUM(p.amount),0) AS cash_revenue
         FROM payments p JOIN orders o ON o.id=p.order_id
        WHERE o.shift_id=$1 AND p.method='CASH'`,
            [shiftId]
        );

        const expected = toNum(shift.opening_cash) + toNum(rev.rows[0].cash_revenue);
        const variance = toNum(actualCash) - expected;

        if (variance !== 0 && !note) {
            const err = new Error('Lệch két phải có ghi chú giải trình');
            err.status = 400;
            throw err;
        }

        await client.query(
            `UPDATE shifts SET actual_cash=$1, expected_cash=$2, variance=$3,
        note=$4, status=$5, closed_at=NOW() WHERE id=$6`,
            [
                actualCash.toFixed(2),
                expected.toFixed(2),
                variance.toFixed(2),
                note || null,
                variance === 0 ? 'CLOSED' : 'PENDING_APPROVAL',
                shiftId,
            ]
        );
        await client.query('COMMIT');
        return { expected, actual: toNum(actualCash), variance };
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}
module.exports = { openShift, closeShift };