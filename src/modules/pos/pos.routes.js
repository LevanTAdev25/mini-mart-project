const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const idempotency = require('../../middlewares/idempotency');
const { checkout } = require('./pos.service');

const positiveInt = z.number().int().min(1).max(2147483647);
const checkoutInput = z.object({
    shiftId: positiveInt,
    items: z.array(z.object({ unit_id: positiveInt, qty: positiveInt })).min(1),
    payments: z.array(z.object({
        method: z.enum(['CASH', 'BANK', 'MIXED']),
        amount: z.number().min(0).lt(1e13),
    })).min(1),
});

router.post('/checkout', auth, authorize('CASHIER', 'MANAGER'), idempotency(), async (req, res) => {
    const input = checkoutInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Invalid checkout data' });

    const result = await checkout({ ...input.data, cashierId: req.user.id });
    res.status(201).json(result);
});

module.exports = router;
