const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { checkout } = require('./pos.service');
const { maxAmount } = require('../../utils/money');

const positiveInt = z.number().int().min(1).max(2147483647);
const checkoutInput = z.object({
    shiftId: positiveInt,
    items: z.array(z.object({ unit_id: positiveInt, qty: positiveInt })).min(1),
    payments: z.array(z.object({
        method: z.enum(['CASH', 'BANK', 'MIXED']),
        amount: z.number().min(0).max(maxAmount),
    })).min(1),
    discountAmount: z.number().min(0).max(maxAmount).default(0),
});

router.post('/checkout', auth, authorize('CASHIER', 'MANAGER'), async (req, res) => {
    const input = checkoutInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Thông tin thanh toán không hợp lệ.' });

    const idempotencyKey = req.get('Idempotency-Key');
    if (idempotencyKey !== undefined && !/^[!-~]{1,128}$/.test(idempotencyKey)) {
        return res.status(400).json({ message: 'Giá trị Idempotency-Key không hợp lệ.' });
    }

    const result = await checkout({ ...input.data, cashierId: req.user.id, idempotencyKey });
    res.status(201).json(result);
});

module.exports = router;
