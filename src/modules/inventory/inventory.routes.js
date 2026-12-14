const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { importBatch } = require('./inventory.service');
const { maxAmount } = require('../../utils/money');

const batch = z.object({
    productId: z.number().int().min(1).max(2147483647),
    batchCode: z.string().trim().min(1).max(50),
    importPrice: z.number().min(0).max(maxAmount),
    mfgDate: z.iso.date().nullish(),
    expDate: z.iso.date().nullish(),
    qty: z.number().int().min(1).max(2147483647),
}).refine(({ mfgDate, expDate }) => !mfgDate || !expDate || mfgDate <= expDate);

router.post('/import', auth, authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const input = batch.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Thông tin lô nhập kho không hợp lệ.' });

    const result = await importBatch({ ...input.data, userId: req.user.id });
    res.status(201).json(result);
});

module.exports = router;
