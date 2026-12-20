const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { listOrders, getOrderDetail, returnOrder } = require('./order.service');

const date = z.iso.date().refine(value => value >= '0001-01-01');
const history = z.object({
    from: date.optional(),
    to: date.optional(),
    page: z.coerce.number().int().min(1).max(2147483647).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
}).strict().refine(({ from, to }) => !from || !to || from <= to);
const orderId = z.string().regex(/^[1-9]\d{0,18}$/)
    .refine(id => id.length < 19 || id <= '9223372036854775807');
const returnInput = z.strictObject({
    note: z.string().trim().max(500).refine((v) => !v.includes('\0')).optional(),
});

router.use(auth, authorize('CASHIER', 'MANAGER', 'ADMIN'), (req, res, next) => {
    if (req.user.role === 'CASHIER') {
        if (!z.int32().positive().safeParse(req.user.id).success) {
            return res.status(401).json({ message: 'Mã xác thực không hợp lệ.' });
        }
        res.locals.cashierId = req.user.id;
    } else {
        res.locals.cashierId = null;
    }
    next();
});

router.get('/', async (req, res) => {
    const input = history.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc lịch sử hóa đơn không hợp lệ.' });
    res.json(await listOrders({ cashierId: res.locals.cashierId, ...input.data }));
});

router.get('/:id', async (req, res) => {
    const id = orderId.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: 'Mã hóa đơn không hợp lệ.' });
    const order = await getOrderDetail({ cashierId: res.locals.cashierId, orderId: id.data });
    if (!order) return res.status(404).json({ message: 'Không tìm thấy hóa đơn.' });
    res.json(order);
});

router.post('/:id/return', authorize('MANAGER', 'ADMIN'), async (req, res) => {
    const id = orderId.safeParse(req.params.id);
    const input = returnInput.safeParse(req.body ?? {});
    if (!id.success || !input.success) {
        return res.status(400).json({ message: 'Thông tin hoàn trả hóa đơn không hợp lệ.' });
    }
    res.json(await returnOrder({ orderId: id.data, userId: req.user.id, note: input.data.note }));
});

module.exports = router;
