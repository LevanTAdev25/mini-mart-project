const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { getSalesReport } = require('./report.service');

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

    res.json(await getSalesReport(input.data));
});

module.exports = router;
