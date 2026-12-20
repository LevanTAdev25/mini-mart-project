const prisma = require('../../config/prisma');

async function getSalesReport({ from, to, shiftId, groupBy }) {
    const rows = await prisma.$queryRaw`
        WITH selected_orders AS (
            SELECT id, total,
                   CASE ${groupBy}::text
                     WHEN 'shift' THEN shift_id::text
                     WHEN 'month' THEN to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')
                     ELSE to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD')
                   END AS bucket
            FROM orders
            WHERE status='COMPLETED'
              AND (${from ?? null}::date IS NULL OR created_at >= (${from ?? null}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
              AND (${to ?? null}::date IS NULL OR created_at < ((${to ?? null}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
              AND (${shiftId ?? null}::int IS NULL OR shift_id=${shiftId ?? null}::int)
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
        ORDER BY CASE WHEN ${groupBy}::text='shift' THEN o.bucket::int END, o.bucket
    `;

    return { groupBy, rows };
}

module.exports = { getSalesReport };
