const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { importBatch, listBatches, listLowStock, adjustBatch, listMovements } = require('./inventory.service');
const { maxAmount } = require('../../utils/money');

const positiveInt = z.number().int().min(1).max(2147483647);
const noNul = (v) => !v.includes('\0');
const date = z.iso.date().refine((value) => value >= '0001-01-01');

const batch = z.object({
    productId: positiveInt,
    batchCode: z.string().trim().min(1).max(50).refine(noNul),
    importPrice: z.number().min(0).max(maxAmount),
    mfgDate: z.iso.date().nullish(),
    expDate: z.iso.date().nullish(),
    qty: positiveInt,
}).refine(({ mfgDate, expDate }) => !mfgDate || !expDate || mfgDate <= expDate);

const batchesQuery = z.strictObject({
    productId: z.coerce.number().pipe(positiveInt).optional(),
    status: z.enum(['ACTIVE', 'EXPIRED']).optional(),
    expiringInDays: z.coerce.number().int().min(0).max(3650).optional(),
    page: z.coerce.number().int().min(1).max(2147483647).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const adjustInput = z.strictObject({
    batchId: positiveInt,
    type: z.enum(['STOCKTAKE_ADJUST', 'DAMAGED', 'EXPIRED_WRITEOFF']),
    qtyChange: z.number().int().min(-2147483647).max(2147483647).refine((v) => v !== 0),
    note: z.string().trim().max(500).refine(noNul).optional(),
}).refine(({ type, qtyChange }) => type === 'STOCKTAKE_ADJUST' || qtyChange < 0);

const movementsQuery = z.strictObject({
    productId: z.coerce.number().pipe(positiveInt).optional(),
    batchId: z.coerce.number().pipe(positiveInt).optional(),
    type: z.enum(['IMPORT', 'SALE', 'RETURN', 'EXPIRED_WRITEOFF', 'DAMAGED', 'STOCKTAKE_ADJUST']).optional(),
    from: date.optional(),
    to: date.optional(),
    page: z.coerce.number().int().min(1).max(2147483647).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
}).refine(({ from, to }) => !from || !to || from <= to);

router.use(auth, authorize('ADMIN', 'MANAGER'));

router.post('/import', async (req, res) => {
    const input = batch.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Thông tin lô nhập kho không hợp lệ.' });

    const result = await importBatch({ ...input.data, userId: req.user.id });
    res.status(201).json(result);
});

router.get('/batches', async (req, res) => {
    const input = batchesQuery.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc lô hàng không hợp lệ.' });

    res.json(await listBatches(input.data));
});

router.get('/low-stock', async (req, res) => {
    res.json(await listLowStock());
});

router.post('/adjust', async (req, res) => {
    const input = adjustInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Thông tin điều chỉnh kho không hợp lệ.' });

    res.json(await adjustBatch({ ...input.data, userId: req.user.id }));
});

router.get('/movements', async (req, res) => {
    const input = movementsQuery.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc lịch sử kho không hợp lệ.' });

    res.json(await listMovements(input.data));
});

module.exports = router;
