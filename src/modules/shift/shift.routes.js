const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { openShift, getCurrentShift, closeShift } = require('./shift.service');
const { maxAmount } = require('../../utils/money');

const cash = z.number().min(0).max(maxAmount);
const opening = z.object({ openingCash: cash });
const closing = z.object({
    shiftId: z.number().int().min(1).max(2147483647),
    actualCash: cash,
    note: z.string().trim().optional(),
});

router.use(auth, authorize('CASHIER', 'MANAGER'));

router.get('/current', async (req, res) => {
    res.json(await getCurrentShift(req.user.id));
});

router.post('/open', async (req, res) => {
    const input = opening.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Invalid opening cash' });

    res.status(201).json(await openShift(req.user.id, input.data.openingCash));
});

router.post('/close', async (req, res) => {
    const input = closing.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Invalid shift or closing cash' });

    res.json(await closeShift({ ...input.data, cashierId: req.user.id }));
});

module.exports = router;
