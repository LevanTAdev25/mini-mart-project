const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const {
    getSalesReport,
    exportSalesReportExcel,
    getTopProducts,
    getInventoryValuation,
} = require('./report.service');

const isoDate = z.iso.date().refine((v) => v >= '0001-01-01');

const salesQuery = z.object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    shiftId: z.coerce.number().int().min(1).max(2147483647).optional(),
    groupBy: z.enum(['day', 'month', 'shift']).default('day'),
}).strict().refine(({ from, to, shiftId }) => {
    if (from && to) return from <= to && from >= '0001-01-01' && to >= '0001-01-01';
    return Boolean(shiftId) && !from && !to;
});

const topProductsQuery = z.strictObject({
    from: isoDate.optional(),
    to: isoDate.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(10),
    sortBy: z.enum(['revenue', 'qty']).default('revenue'),
}).refine(({ from, to }) => !from || !to || from <= to);

const valuationQuery = z.strictObject({
    includeInactive: z.enum(['true', 'false']).default('false'),
});

router.use(auth, authorize('ADMIN', 'MANAGER'));

router.get('/sales', async (req, res) => {
    const input = salesQuery.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc báo cáo không hợp lệ.' });

    res.json(await getSalesReport(input.data));
});

router.get('/sales/export', async (req, res) => {
    const input = salesQuery.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc báo cáo không hợp lệ.' });

    const buffer = await exportSalesReportExcel(input.data);
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', 'attachment; filename="sales-report.xlsx"');
    res.send(Buffer.from(buffer));
});

router.get('/top-products', async (req, res) => {
    const input = topProductsQuery.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc sản phẩm bán chạy không hợp lệ.' });

    res.json(await getTopProducts(input.data));
});

router.get('/inventory-valuation', async (req, res) => {
    const input = valuationQuery.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc định giá tồn kho không hợp lệ.' });

    res.json(await getInventoryValuation({ includeInactive: input.data.includeInactive === 'true' }));
});

module.exports = router;
