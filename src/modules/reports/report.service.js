const ExcelJS = require('exceljs');
const prisma = require('../../config/prisma');
const { cached } = require('../../config/cache');
const { todayVnString } = require('../../utils/date');

const reportTtl = (to) => (to && to < todayVnString() ? 900 : 120);

function decimalToBigIntCents(value) {
    const str = String(value ?? '0.00');
    const neg = str.startsWith('-');
    const [whole, frac = ''] = (neg ? str.slice(1) : str).split('.');
    const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0').slice(0, 2));
    return neg ? -cents : cents;
}

function bigIntCentsToMoney(cents) {
    const sign = cents < 0n ? '-' : '';
    const abs = cents < 0n ? -cents : cents;
    return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

async function getSalesReport({ from, to, shiftId, groupBy }) {
    const key = `sales:${from ?? ''}:${to ?? ''}:${shiftId ?? ''}:${groupBy}`;
    return cached('reports', key, reportTtl(to), async () => {
        const rows = groupBy === 'shift'
            ? await prisma.$queryRaw`
                WITH selected_orders AS (
                    SELECT id, total, status, shift_id::text AS bucket
                    FROM orders
                    WHERE status IN ('COMPLETED', 'REFUNDED')
                      AND (${from ?? null}::date IS NULL OR created_at >= (${from ?? null}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                      AND (${to ?? null}::date IS NULL OR created_at < ((${to ?? null}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                      AND (${shiftId ?? null}::int IS NULL OR shift_id = ${shiftId ?? null}::int)
                ), completed_orders AS (
                    SELECT id, total, bucket FROM selected_orders WHERE status = 'COMPLETED'
                ), order_costs AS (
                    SELECT o.id,
                           SUM(-m.qty_change::numeric * m.unit_cost) AS cogs,
                           COUNT(m.id) = 0 OR COUNT(m.id) <> COUNT(m.unit_cost) AS missing_cost
                    FROM completed_orders o
                    LEFT JOIN stock_movements m ON m.reference_id = o.id
                        AND m.type = 'SALE' AND m.reference_type = 'ORDER'
                    GROUP BY o.id
                ), sales_agg AS (
                    SELECT o.bucket,
                           COUNT(*)::int AS "orderCount",
                           SUM(o.total)::text AS revenue,
                           CASE WHEN NOT BOOL_OR(c.missing_cost) THEN SUM(c.cogs)::text END AS cogs,
                           CASE WHEN NOT BOOL_OR(c.missing_cost) THEN (SUM(o.total) - SUM(c.cogs))::text END AS "grossProfit",
                           COUNT(*) FILTER (WHERE c.missing_cost)::int AS "ordersWithoutCost"
                    FROM completed_orders o JOIN order_costs c ON c.id = o.id
                    GROUP BY o.bucket
                ), refund_agg AS (
                    SELECT bucket,
                           COUNT(*)::int AS "refundedCount",
                           SUM(total)::text AS "refundedTotal"
                    FROM selected_orders WHERE status = 'REFUNDED'
                    GROUP BY bucket
                ), buckets AS (
                    SELECT bucket FROM sales_agg
                    UNION
                    SELECT bucket FROM refund_agg
                )
                SELECT b.bucket,
                       COALESCE(s."orderCount", 0)::int AS "orderCount",
                       COALESCE(s.revenue, '0.00') AS revenue,
                       CASE WHEN s.bucket IS NULL THEN '0.00' ELSE s.cogs END AS cogs,
                       CASE WHEN s.bucket IS NULL THEN '0.00' ELSE s."grossProfit" END AS "grossProfit",
                       COALESCE(s."ordersWithoutCost", 0)::int AS "ordersWithoutCost",
                       COALESCE(r."refundedCount", 0)::int AS "refundedCount",
                       COALESCE(r."refundedTotal", '0.00') AS "refundedTotal",
                       NULL::text AS "inventoryLoss",
                       NULL::text AS "netProfitEstimate"
                FROM buckets b
                LEFT JOIN sales_agg s ON s.bucket = b.bucket
                LEFT JOIN refund_agg r ON r.bucket = b.bucket
                ORDER BY b.bucket::int, b.bucket
            `
            : await prisma.$queryRaw`
                WITH selected_orders AS (
                    SELECT id, total, status,
                           CASE ${groupBy}::text
                             WHEN 'month' THEN to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')
                             ELSE to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD')
                           END AS bucket
                    FROM orders
                    WHERE status IN ('COMPLETED', 'REFUNDED')
                      AND (${from ?? null}::date IS NULL OR created_at >= (${from ?? null}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                      AND (${to ?? null}::date IS NULL OR created_at < ((${to ?? null}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                      AND (${shiftId ?? null}::int IS NULL OR shift_id = ${shiftId ?? null}::int)
                ), completed_orders AS (
                    SELECT id, total, bucket FROM selected_orders WHERE status = 'COMPLETED'
                ), order_costs AS (
                    SELECT o.id,
                           SUM(-m.qty_change::numeric * m.unit_cost) AS cogs,
                           COUNT(m.id) = 0 OR COUNT(m.id) <> COUNT(m.unit_cost) AS missing_cost
                    FROM completed_orders o
                    LEFT JOIN stock_movements m ON m.reference_id = o.id
                        AND m.type = 'SALE' AND m.reference_type = 'ORDER'
                    GROUP BY o.id
                ), sales_agg AS (
                    SELECT o.bucket,
                           COUNT(*)::int AS "orderCount",
                           SUM(o.total) AS revenue_num,
                           CASE WHEN NOT BOOL_OR(c.missing_cost) THEN SUM(c.cogs) END AS cogs_num,
                           CASE WHEN NOT BOOL_OR(c.missing_cost) THEN (SUM(o.total) - SUM(c.cogs)) END AS gross_profit_num,
                           COUNT(*) FILTER (WHERE c.missing_cost)::int AS "ordersWithoutCost"
                    FROM completed_orders o JOIN order_costs c ON c.id = o.id
                    GROUP BY o.bucket
                ), refund_agg AS (
                    SELECT bucket,
                           COUNT(*)::int AS "refundedCount",
                           SUM(total)::text AS "refundedTotal"
                    FROM selected_orders WHERE status = 'REFUNDED'
                    GROUP BY bucket
                ), loss_agg AS (
                    SELECT CASE ${groupBy}::text
                             WHEN 'month' THEN to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM')
                             ELSE to_char(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD')
                           END AS bucket,
                           SUM(-qty_change::numeric * COALESCE(unit_cost, 0)) AS loss_num
                    FROM stock_movements
                    WHERE (type IN ('EXPIRED_WRITEOFF', 'DAMAGED') OR (type = 'STOCKTAKE_ADJUST' AND qty_change < 0))
                      AND ${shiftId ?? null}::int IS NULL
                      AND (${from ?? null}::date IS NULL OR created_at >= (${from ?? null}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                      AND (${to ?? null}::date IS NULL OR created_at < ((${to ?? null}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                    GROUP BY bucket
                ), buckets AS (
                    SELECT bucket FROM sales_agg
                    UNION
                    SELECT bucket FROM refund_agg
                    UNION
                    SELECT bucket FROM loss_agg
                )
                SELECT b.bucket,
                       COALESCE(s."orderCount", 0)::int AS "orderCount",
                       ROUND(COALESCE(s.revenue_num, 0)::numeric, 2)::text AS revenue,
                       CASE WHEN s.bucket IS NULL THEN '0.00' ELSE s.cogs_num::text END AS cogs,
                       CASE WHEN s.bucket IS NULL THEN '0.00' ELSE s.gross_profit_num::text END AS "grossProfit",
                       COALESCE(s."ordersWithoutCost", 0)::int AS "ordersWithoutCost",
                       COALESCE(r."refundedCount", 0)::int AS "refundedCount",
                       COALESCE(r."refundedTotal", '0.00') AS "refundedTotal",
                       ROUND(COALESCE(l.loss_num, 0)::numeric, 2)::text AS "inventoryLoss",
                       CASE
                         WHEN s.bucket IS NULL THEN ROUND((-COALESCE(l.loss_num, 0))::numeric, 2)::text
                         WHEN s.gross_profit_num IS NOT NULL THEN ROUND((s.gross_profit_num - COALESCE(l.loss_num, 0))::numeric, 2)::text
                       END AS "netProfitEstimate"
                FROM buckets b
                LEFT JOIN sales_agg s ON s.bucket = b.bucket
                LEFT JOIN refund_agg r ON r.bucket = b.bucket
                LEFT JOIN loss_agg l ON l.bucket = b.bucket
                ORDER BY b.bucket
            `;

        return { groupBy, rows };
    });
}

async function exportSalesReportExcel(params) {
    const report = await getSalesReport(params);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Bao cao doanh thu');
    sheet.columns = [
        { header: 'Kỳ', key: 'bucket', width: 18 },
        { header: 'Số đơn', key: 'orderCount', width: 12 },
        { header: 'Doanh thu', key: 'revenue', width: 18 },
        { header: 'Giá vốn', key: 'cogs', width: 18 },
        { header: 'Lợi nhuận gộp', key: 'grossProfit', width: 18 },
        { header: 'Đơn thiếu giá vốn', key: 'ordersWithoutCost', width: 20 },
        { header: 'Số đơn hoàn', key: 'refundedCount', width: 14 },
        { header: 'Tiền hoàn trả', key: 'refundedTotal', width: 18 },
        { header: 'Thất thoát kho', key: 'inventoryLoss', width: 18 },
        { header: 'Lợi nhuận ròng ước tính', key: 'netProfitEstimate', width: 24 },
    ];
    for (const row of report.rows) {
        sheet.addRow(row);
    }
    return workbook.xlsx.writeBuffer();
}

async function getTopProducts({ from, to, limit, sortBy }) {
    const key = `top-products:${from ?? ''}:${to ?? ''}:${limit}:${sortBy}`;
    return cached('reports', key, reportTtl(to), async () => {
        const rows = sortBy === 'qty'
            ? await prisma.$queryRaw`
                SELECT p.id AS "productId", p.sku, p.name,
                       SUM(i.base_qty)::int AS "totalBaseQty",
                       ROUND(SUM(i.line_total)::numeric, 2)::text AS "grossRevenue",
                       ROUND(SUM(i.line_total - CASE WHEN o.subtotal > 0 THEN o.discount_total * (i.line_total / o.subtotal) ELSE 0 END)::numeric, 2)::text AS "netRevenue",
                       ROUND(SUM(i.line_total - CASE WHEN o.subtotal > 0 THEN o.discount_total * (i.line_total / o.subtotal) ELSE 0 END)::numeric, 2)::text AS revenue
                FROM order_items i
                JOIN orders o ON o.id = i.order_id
                JOIN products p ON p.id = i.product_id
                WHERE o.status = 'COMPLETED'
                  AND (${from ?? null}::date IS NULL OR o.created_at >= (${from ?? null}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                  AND (${to ?? null}::date IS NULL OR o.created_at < ((${to ?? null}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                GROUP BY p.id, p.sku, p.name
                ORDER BY SUM(i.base_qty) DESC, SUM(i.line_total - CASE WHEN o.subtotal > 0 THEN o.discount_total * (i.line_total / o.subtotal) ELSE 0 END) DESC
                LIMIT ${limit}
            `
            : await prisma.$queryRaw`
                SELECT p.id AS "productId", p.sku, p.name,
                       SUM(i.base_qty)::int AS "totalBaseQty",
                       ROUND(SUM(i.line_total)::numeric, 2)::text AS "grossRevenue",
                       ROUND(SUM(i.line_total - CASE WHEN o.subtotal > 0 THEN o.discount_total * (i.line_total / o.subtotal) ELSE 0 END)::numeric, 2)::text AS "netRevenue",
                       ROUND(SUM(i.line_total - CASE WHEN o.subtotal > 0 THEN o.discount_total * (i.line_total / o.subtotal) ELSE 0 END)::numeric, 2)::text AS revenue
                FROM order_items i
                JOIN orders o ON o.id = i.order_id
                JOIN products p ON p.id = i.product_id
                WHERE o.status = 'COMPLETED'
                  AND (${from ?? null}::date IS NULL OR o.created_at >= (${from ?? null}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                  AND (${to ?? null}::date IS NULL OR o.created_at < ((${to ?? null}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                GROUP BY p.id, p.sku, p.name
                ORDER BY SUM(i.line_total - CASE WHEN o.subtotal > 0 THEN o.discount_total * (i.line_total / o.subtotal) ELSE 0 END) DESC, SUM(i.base_qty) DESC
                LIMIT ${limit}
            `;
        return { sortBy, limit, rows };
    });
}

async function getInventoryValuation({ includeInactive = false } = {}) {
    return cached('reports', `inventory-valuation:${includeInactive}`, 120, async () => {
        const rows = await prisma.$queryRaw`
            SELECT p.id AS "productId", p.sku, p.name, p.base_unit AS "baseUnit",
                   SUM(b.remaining_qty)::int AS "totalBaseQty",
                   ROUND(SUM(b.remaining_qty::numeric * b.import_price), 2)::text AS "totalValue"
            FROM inventory_batches b
            JOIN products p ON p.id = b.product_id
            WHERE b.remaining_qty > 0
              AND b.status = 'ACTIVE'
              AND (b.expiry_date IS NULL OR b.expiry_date > (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
              AND (${includeInactive}::boolean OR p.is_active = true)
            GROUP BY p.id, p.sku, p.name, p.base_unit
            ORDER BY SUM(b.remaining_qty::numeric * b.import_price) DESC, p.id ASC
        `;
        const totalCents = rows.reduce((sum, r) => sum + decimalToBigIntCents(r.totalValue), 0n);
        return { grandTotalValue: bigIntCentsToMoney(totalCents), items: rows };
    });
}

module.exports = {
    getSalesReport,
    exportSalesReportExcel,
    getTopProducts,
    getInventoryValuation,
};
