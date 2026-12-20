const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { openShift, getCurrentShift, closeShift, listShiftHistory, listPendingShifts, approveShift } = require('./shift.service');
const { maxAmount } = require('../../utils/money');

const cash = z.number().min(0).max(maxAmount);
const shiftId = z.number().int().min(1).max(2147483647);
const opening = z.object({ openingCash: cash });
const closing = z.object({
    shiftId,
    actualCash: cash,
    note: z.string().trim().refine((v) => !v.includes('\0')).optional(),
});
const approval = z.object({ shiftId });
const history = z.object({
    status: z.enum(['OPEN', 'CLOSED', 'PENDING_APPROVAL']).optional(),
    cashierId: z.coerce.number().pipe(shiftId).optional(),
    page: z.coerce.number().int().min(1).max(2147483647).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
}).strict();

router.use(auth, authorize('CASHIER', 'MANAGER', 'ADMIN'));

router.get('/current', async (req, res) => {
    res.json(await getCurrentShift(req.user.id));
});

router.get('/history', async (req, res) => {
    const input = history.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc lịch sử ca không hợp lệ.' });

    const filters = input.data;
    if (req.user.role === 'CASHIER') {
        if (!shiftId.safeParse(req.user.id).success) {
            return res.status(401).json({ message: 'Mã xác thực không hợp lệ hoặc đã hết hạn.' });
        }
        if (filters.cashierId !== undefined && filters.cashierId !== req.user.id) {
            return res.status(403).json({ message: 'Bạn chỉ có thể xem lịch sử ca của mình.' });
        }
        filters.cashierId = req.user.id;
    }

    res.json(await listShiftHistory(filters));
});

router.post('/open', async (req, res) => {
    const input = opening.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Số tiền đầu ca không hợp lệ.' });

    res.status(201).json(await openShift(req.user.id, input.data.openingCash));
});

router.post('/close', async (req, res) => {
    const input = closing.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Mã ca hoặc số tiền cuối ca không hợp lệ.' });

    res.json(await closeShift({ ...input.data, cashierId: req.user.id }));
});

router.get('/pending', authorize('MANAGER', 'ADMIN'), async (req, res) => {
    res.json(await listPendingShifts());
});

router.post('/approve', authorize('MANAGER', 'ADMIN'), async (req, res) => {
    const input = approval.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Mã ca không hợp lệ.' });

    res.json(await approveShift(input.data.shiftId));
});

module.exports = router;
