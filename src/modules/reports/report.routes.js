const router = require('express').Router();
const { z } = require('zod');
const pool = require('../../config/db');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');

const salesQuery = z.object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    shiftId: z.coerce.number().int().min(1).max(2147483647).optional(),
    groupBy: z.enum(['day', 'month', 'shift']).default('day'),
}).strict().refine(({ from, to, shiftId }) => {
    if (from && to) return from <= to && from >= '0001-01-01' && to >= '0001-01-01';
    return Boolean(shiftId) && !from && !to;
});

router.get('/sales', auth, authorize('ADMIN'), async (req, res) => {
    const input = salesQuery.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc báo cáo không hợp lệ.' });
    const { from, to, shiftId, groupBy } = input.data;
    const { rows } = await pool.query(
        `WITH selected_orders AS (
            SELECT id, total,
                   CASE $4::text
                     WHEN 'shift' THEN shift_id::text
                     WHEN 'month' THEN to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')
                     ELSE to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD')
                   END AS bucket
            FROM orders
            WHERE status='COMPLETED'
              AND ($1::date IS NULL OR created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
              AND ($2::date IS NULL OR created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
              AND ($3::int IS NULL OR shift_id=$3)
        ), order_costs AS (
            SELECT o.id,
                   SUM(-m.qty_change::numeric * m.unit_cost) AS cogs,
                   COUNT(m.id) = 0 OR COUNT(m.id) <> COUNT(m.unit_cost) AS missing_cost
            FROM selected_orders o
            LEFT JOIN stock_movements m ON m.reference_id=o.id
                AND m.type='SALE' AND m.reference_type='ORDER'
            GROUP BY o.id
        )
        SELECT o.bucket, COUNT(*)::int AS "orderCount", SUM(o.total)::text AS revenue,
               CASE WHEN NOT BOOL_OR(c.missing_cost) THEN SUM(c.cogs)::text END AS cogs,
               CASE WHEN NOT BOOL_OR(c.missing_cost) THEN (SUM(o.total) - SUM(c.cogs))::text END AS "grossProfit",
               COUNT(*) FILTER (WHERE c.missing_cost)::int AS "ordersWithoutCost"
        FROM selected_orders o JOIN order_costs c ON c.id=o.id
        GROUP BY o.bucket
        ORDER BY CASE WHEN $4='shift' THEN o.bucket::int END, o.bucket`,
        [from, to, shiftId, groupBy]
    );

    res.json({ groupBy, rows });
});

module.exports = router;
