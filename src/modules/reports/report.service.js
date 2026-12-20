const ExcelJS = require('exceljs');
const prisma = require('../../config/prisma');
const { cached } = require('../../config/cache');

const todayVn = () => new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
const reportTtl = (to) => (to && to < todayVn() ? 900 : 120);

function decimalToBigIntCents(value) {
    const str = String(value ?? '0.00');
    const [whole, frac = ''] = str.split('.');
    return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0').slice(0, 2));
}

function bigIntCentsToMoney(cents) {
    const sign = cents < 0n ? '-' : '';
    const abs = cents < 0n ? -cents : cents;
    return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

async function getSalesReport({ from, to, shiftId, groupBy }) {
    const key = `sales:${from ?? ''}:${to ?? ''}:${shiftId ?? ''}:${groupBy}`;
    return cached('reports', key, reportTtl(to), async () => {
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
                       SUM(i.line_total)::text AS revenue
                FROM order_items i
                JOIN orders o ON o.id = i.order_id
                JOIN products p ON p.id = i.product_id
                WHERE o.status = 'COMPLETED'
                  AND (${from ?? null}::date IS NULL OR o.created_at >= (${from ?? null}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                  AND (${to ?? null}::date IS NULL OR o.created_at < ((${to ?? null}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                GROUP BY p.id, p.sku, p.name
                ORDER BY SUM(i.base_qty) DESC, SUM(i.line_total) DESC
                LIMIT ${limit}
            `
            : await prisma.$queryRaw`
                SELECT p.id AS "productId", p.sku, p.name,
                       SUM(i.base_qty)::int AS "totalBaseQty",
                       SUM(i.line_total)::text AS revenue
                FROM order_items i
                JOIN orders o ON o.id = i.order_id
                JOIN products p ON p.id = i.product_id
                WHERE o.status = 'COMPLETED'
                  AND (${from ?? null}::date IS NULL OR o.created_at >= (${from ?? null}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                  AND (${to ?? null}::date IS NULL OR o.created_at < ((${to ?? null}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
                GROUP BY p.id, p.sku, p.name
                ORDER BY SUM(i.line_total) DESC, SUM(i.base_qty) DESC
                LIMIT ${limit}
            `;
        return { sortBy, limit, rows };
    });
}

async function getInventoryValuation() {
    return cached('reports', 'inventory-valuation', 120, async () => {
        const rows = await prisma.$queryRaw`
            SELECT p.id AS "productId", p.sku, p.name, p.base_unit AS "baseUnit",
                   SUM(b.remaining_qty)::int AS "totalBaseQty",
                   SUM(b.remaining_qty::numeric * b.import_price)::numeric(18,2)::text AS "totalValue"
            FROM inventory_batches b
            JOIN products p ON p.id = b.product_id
            WHERE b.remaining_qty > 0
              AND b.status = 'ACTIVE'
              AND (b.expiry_date IS NULL OR b.expiry_date > CURRENT_DATE)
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
