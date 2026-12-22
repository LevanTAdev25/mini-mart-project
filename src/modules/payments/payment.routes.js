const { timingSafeEqual } = require('node:crypto');
const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { maxAmount } = require('../../utils/money');
const {
    createVietQRPayment,
    getVietQRPaymentStatus,
    cancelVietQRPayment,
    confirmVietQRPaymentManual,
    handleSepayWebhook,
} = require('./payment.service');

const MAX_BIGINT = 9223372036854775807n;
const positiveInt = z.int().min(1).max(2147483647);
const noNullString = z.string().refine((v) => !v.includes('\0'));

const vietqrInput = z.object({
    shiftId: positiveInt,
    items: z.array(z.object({ unit_id: positiveInt, qty: positiveInt })).min(1),
    payments: z.array(z.object({
        method: z.enum(['CASH', 'BANK']),
        amount: z.number().gt(0).max(maxAmount),
    })).min(1),
    discountAmount: z.number().min(0).max(maxAmount).default(0),
    discountReason: noNullString.trim().min(1).max(500).optional(),
});

const cancelInput = z.strictObject({
    note: noNullString.max(500).optional(),
});

const confirmInput = z.strictObject({
    referenceCode: noNullString.trim().min(1).max(80).optional(),
});

const webhookInput = z.looseObject({
    id: z.union([z.int(), noNullString.min(1).max(80)]),
    transferType: noNullString.min(1).max(20),
    transferAmount: z.number().min(0).max(maxAmount),
    content: noNullString.max(1000).optional().default(''),
    accountNumber: noNullString.max(60).optional(),
});

function parseOrderId(raw) {
    if (!/^[1-9][0-9]{0,18}$/.test(raw)) return null;
    const id = BigInt(raw);
    return id <= MAX_BIGINT ? raw : null;
}

function verifySepayAuth(req, res, next) {
    const secret = process.env.VIETQR_WEBHOOK_SECRET;
    if (!secret) {
        return res.status(503).json({ message: 'Chưa cấu hình xác thực webhook VietQR.' });
    }
    const header = req.get('Authorization') || '';
    const match = header.match(/^Apikey\s+(.+)$/i);
    if (!match) {
        return res.status(401).json({ message: 'Mã xác thực webhook không hợp lệ.' });
    }
    const provided = Buffer.from(match[1]);
    const expected = Buffer.from(secret);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        return res.status(401).json({ message: 'Mã xác thực webhook không hợp lệ.' });
    }
    next();
}

router.post('/vietqr/webhook', verifySepayAuth, async (req, res) => {
    const input = webhookInput.safeParse(req.body);
    if (!input.success) {
        return res.status(400).json({ message: 'Dữ liệu webhook không hợp lệ.' });
    }
    const result = await handleSepayWebhook(input.data);
    res.json(result);
});

router.post('/vietqr', auth, authorize('CASHIER', 'MANAGER'), async (req, res) => {
    const input = vietqrInput.safeParse(req.body);
    if (!input.success) {
        return res.status(400).json({ message: 'Thông tin thanh toán VietQR không hợp lệ.' });
    }
    const idempotencyKey = req.get('Idempotency-Key');
    if (idempotencyKey !== undefined && !/^[!-~]{1,128}$/.test(idempotencyKey)) {
        return res.status(400).json({ message: 'Giá trị Idempotency-Key không hợp lệ.' });
    }
    const result = await createVietQRPayment({
        ...input.data,
        cashierId: req.user.id,
        actorRole: req.user.role,
        idempotencyKey,
    });
    res.status(201).json(result);
});

router.get('/vietqr/:orderId/status', auth, authorize('CASHIER', 'MANAGER', 'ADMIN'), async (req, res) => {
    const orderId = parseOrderId(req.params.orderId);
    if (!orderId) return res.status(400).json({ message: 'Mã hóa đơn không hợp lệ.' });

    const cashierId = req.user.role === 'CASHIER' ? req.user.id : null;
    const status = await getVietQRPaymentStatus({ orderId, cashierId });
    if (!status) return res.status(404).json({ message: 'Không tìm thấy hóa đơn thanh toán VietQR.' });
    res.json(status);
});

router.post('/vietqr/:orderId/cancel', auth, authorize('CASHIER', 'MANAGER', 'ADMIN'), async (req, res) => {
    const orderId = parseOrderId(req.params.orderId);
    if (!orderId) return res.status(400).json({ message: 'Mã hóa đơn không hợp lệ.' });

    const input = cancelInput.safeParse(req.body ?? {});
    if (!input.success) return res.status(400).json({ message: 'Thông tin hủy đơn không hợp lệ.' });

    const cashierId = req.user.role === 'CASHIER' ? req.user.id : null;
    const result = await cancelVietQRPayment({
        orderId,
        userId: req.user.id,
        cashierId,
        note: input.data.note,
    });
    res.json(result);
});

router.post('/vietqr/:orderId/confirm', auth, authorize('MANAGER', 'ADMIN'), async (req, res) => {
    const orderId = parseOrderId(req.params.orderId);
    if (!orderId) return res.status(400).json({ message: 'Mã hóa đơn không hợp lệ.' });

    const input = confirmInput.safeParse(req.body ?? {});
    if (!input.success) return res.status(400).json({ message: 'Thông tin xác nhận thanh toán không hợp lệ.' });

    const result = await confirmVietQRPaymentManual({
        orderId,
        userId: req.user.id,
        referenceCode: input.data.referenceCode,
    });
    res.json(result);
});

module.exports = router;
