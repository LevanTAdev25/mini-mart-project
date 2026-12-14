// src/modules/shifts/shift.service.js
const pool = require('../../config/db');
const { fromCents, maxCents, toCents, toMoney } = require('../../utils/money');

async function getCurrentShift(cashierId) {
    const { rows: [shift] } = await pool.query(
        `SELECT id AS "shiftId", opening_cash AS "openingCash", opened_at AS "openedAt"
         FROM shifts WHERE cashier_id=$1 AND status='OPEN'`,
        [cashierId]
    );
    return shift ? { ...shift, openingCash: Number(shift.openingCash) } : null;
}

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

        const expectedCents = toCents(shift.opening_cash) + toCents(rev.rows[0].cash_revenue);
        const actualCents = toCents(actualCash);
        const varianceCents = actualCents - expectedCents;
        if (expectedCents > maxCents || Math.abs(varianceCents) > maxCents) {
            throw Object.assign(new Error('Shift cash is out of range'), { status: 409 });
        }
        const expected = fromCents(expectedCents);
        const actual = fromCents(actualCents);
        const variance = fromCents(varianceCents);

        if (variance !== 0 && !note) {
            const err = new Error('Lệch két phải có ghi chú giải trình');
            err.status = 400;
            throw err;
        }

        await client.query(
            `UPDATE shifts SET actual_cash=$1, expected_cash=$2, variance=$3,
        note=$4, status=$5, closed_at=NOW() WHERE id=$6`,
            [
                toMoney(actual),
                toMoney(expected),
                toMoney(variance),
                note || null,
                variance === 0 ? 'CLOSED' : 'PENDING_APPROVAL',
                shiftId,
            ]
        );
        await client.query('COMMIT');
        return { expected, actual, variance };
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }
}
async function listPendingShifts() {
    const { rows } = await pool.query(
        `SELECT s.id AS "shiftId", s.cashier_id AS "cashierId", u.username AS "cashierUsername",
                s.expected_cash AS expected, s.actual_cash AS actual, s.variance, s.note,
                s.closed_at AS "closedAt"
         FROM shifts s LEFT JOIN users u ON u.id=s.cashier_id
         WHERE s.status='PENDING_APPROVAL'
         ORDER BY s.closed_at, s.id`
    );
    return rows;
}

async function approveShift(shiftId) {
    const { rows: [shift] } = await pool.query(
        `UPDATE shifts SET status='CLOSED'
         WHERE id=$1 AND status='PENDING_APPROVAL'
         RETURNING id AS "shiftId", status`,
        [shiftId]
    );
    if (shift) return shift;

    const { rowCount } = await pool.query('SELECT id FROM shifts WHERE id=$1', [shiftId]);
    if (rowCount === 0) {
        throw Object.assign(new Error('Shift not found'), { status: 404 });
    }
    throw Object.assign(new Error('Shift is not pending approval'), { status: 409 });
}

module.exports = { openShift, getCurrentShift, closeShift, listPendingShifts, approveShift };
