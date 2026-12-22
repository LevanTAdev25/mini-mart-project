const mockPrisma = {
    $transaction: jest.fn(),
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
    order: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
    payment: { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), updateMany: jest.fn(), update: jest.fn(), aggregate: jest.fn() },
    productUnit: { findMany: jest.fn() },
    inventoryBatch: { update: jest.fn() },
    stockMovement: { findMany: jest.fn(), createMany: jest.fn() },
    shift: { update: jest.fn() },
};
jest.mock('../src/config/prisma', () => mockPrisma);

const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createHash } = require('node:crypto');
const prisma = require('../src/config/prisma');
const app = require('../src/app');
const { expireOverdueVietQROrders, extractPaymentCode } = require('../src/modules/payments/payment.service');
const { closeShift } = require('../src/modules/shift/shift.service');

const savedEnv = {
    JWT_SECRET: process.env.JWT_SECRET,
    VIETQR_BANK_ID: process.env.VIETQR_BANK_ID,
    VIETQR_ACCOUNT_NO: process.env.VIETQR_ACCOUNT_NO,
    VIETQR_ACCOUNT_NAME: process.env.VIETQR_ACCOUNT_NAME,
    VIETQR_TEMPLATE: process.env.VIETQR_TEMPLATE,
    VIETQR_CODE_PREFIX: process.env.VIETQR_CODE_PREFIX,
    VIETQR_WEBHOOK_SECRET: process.env.VIETQR_WEBHOOK_SECRET,
};

const auth = (role = 'CASHIER', id = 14) =>
    'Bearer ' + jwt.sign({ id, role, tokenUse: 'access' }, process.env.JWT_SECRET);

let tx;

beforeEach(() => {
    jest.resetAllMocks();
    process.env.JWT_SECRET = 'test-vietqr-secret';
    process.env.VIETQR_BANK_ID = 'VCB';
    process.env.VIETQR_ACCOUNT_NO = '0123456789';
    process.env.VIETQR_ACCOUNT_NAME = 'MINI MART';
    process.env.VIETQR_TEMPLATE = 'compact2';
    process.env.VIETQR_CODE_PREFIX = 'MM';
    process.env.VIETQR_WEBHOOK_SECRET = 'sepay-secret-key';

    tx = {
        $executeRaw: jest.fn().mockResolvedValue(0),
        $queryRaw: jest.fn().mockImplementation(async (strings) => {
            const sql = strings.join('?');
            if (sql.includes('FROM shifts')) return [{ id: 5, opening_cash: '100000.00' }];
            if (sql.includes('FROM inventory_batches')) {
                return [{ id: 10, product_id: 7, remaining_qty: 5, expiry_date: '2099-01-01', import_price: '6000.00' }];
            }
            return [];
        }),
        order: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockResolvedValue({ id: 42n }),
            update: jest.fn().mockResolvedValue({}),
            aggregate: jest.fn().mockResolvedValue({ _sum: { total: '0.00' } }),
        },
        payment: {
            findFirst: jest.fn(),
            findUnique: jest.fn(),
            findMany: jest.fn(),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            update: jest.fn().mockResolvedValue({}),
            aggregate: jest.fn().mockResolvedValue({ _sum: { amount: '0.00' } }),
        },
        productUnit: {
            findMany: jest.fn().mockResolvedValue([
                { id: 1, productId: 7, conversionRate: 1, price: '10000.00' },
            ]),
        },
        inventoryBatch: { update: jest.fn().mockResolvedValue({}) },
        stockMovement: {
            findMany: jest.fn().mockResolvedValue([]),
            createMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        shift: { update: jest.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementation((fn) => fn(tx));
});

afterAll(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
});

test('POST /api/payments/vietqr creates a PENDING_PAYMENT order for pure BANK and reserves FEFO stock', async () => {
    const res = await request(app)
        .post('/api/payments/vietqr')
        .set('Authorization', auth('CASHIER'))
        .send({
            shiftId: 5,
            items: [{ unit_id: 1, qty: 2 }],
            payments: [{ method: 'BANK', amount: 20000 }],
        })
        .expect(201);

    expect(res.body).toMatchObject({
        orderId: '42',
        status: 'PENDING_PAYMENT',
        total: 20000,
        bankAmount: 20000,
        bankInfo: { bankId: 'VCB', accountNo: '0123456789', accountName: 'MINI MART', template: 'compact2' },
    });
    expect(res.body.paymentCode).toMatch(/^MM[0-9A-F]{10}$/);
    expect(res.body.qrUrl).toContain(`https://img.vietqr.io/image/VCB-0123456789-compact2.png?amount=20000&addInfo=${res.body.paymentCode}&accountName=MINI%20MART`);
    expect(tx.order.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
            status: 'PENDING_PAYMENT',
            payments: {
                create: [expect.objectContaining({
                    method: 'BANK',
                    amount: '20000.00',
                    status: 'PENDING',
                    paymentCode: res.body.paymentCode,
                })],
            },
        }),
    }));
    expect(tx.inventoryBatch.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { remainingQty: 3 } });
});

test('POST /api/payments/vietqr supports split CASH + BANK payment', async () => {
    const res = await request(app)
        .post('/api/payments/vietqr')
        .set('Authorization', auth('MANAGER'))
        .send({
            shiftId: 5,
            items: [{ unit_id: 1, qty: 3 }],
            payments: [{ method: 'CASH', amount: 10000 }, { method: 'BANK', amount: 20000 }],
        })
        .expect(201);

    expect(res.body.total).toBe(30000);
    expect(res.body.bankAmount).toBe(20000);
    expect(res.body.qrUrl).toContain('amount=20000');
});

test('POST /api/payments/vietqr handles Idempotency-Key replay and conflict', async () => {
    const payload = { shiftId: 5, items: [{ unit_id: 1, qty: 2 }], payments: [{ method: 'BANK', amount: 20000 }], discountAmount: 0 };
    const fingerprint = createHash('sha256').update(JSON.stringify({ mode: 'VIETQR', ...payload })).digest('hex');
    const expiresAt = new Date('2099-01-01T00:00:00.000Z');
    tx.order.findFirst.mockResolvedValueOnce({
        id: 42n,
        orderCode: 'ORD42',
        status: 'PENDING_PAYMENT',
        total: '20000.00',
        checkoutFingerprint: fingerprint,
        payments: [{ amount: '20000.00', paymentCode: 'MM1234567890', expiresAt }],
    });

    const replay = await request(app)
        .post('/api/payments/vietqr')
        .set('Authorization', auth('CASHIER'))
        .set('Idempotency-Key', 'qr-key-1')
        .send(payload)
        .expect(201);
    expect(replay.body.paymentCode).toBe('MM1234567890');
    expect(replay.body.qrUrl).toContain('addInfo=MM1234567890');
    expect(tx.order.create).not.toHaveBeenCalled();

    tx.order.findFirst.mockResolvedValueOnce({ checkoutFingerprint: 'other' });
    await request(app)
        .post('/api/payments/vietqr')
        .set('Authorization', auth('CASHIER'))
        .set('Idempotency-Key', 'qr-key-1')
        .send(payload)
        .expect(409);
});

test('POST /api/payments/vietqr validates BANK amount, env config, and RBAC', async () => {
    await request(app).post('/api/payments/vietqr').send({}).expect(401);
    await request(app).post('/api/payments/vietqr').set('Authorization', auth('ADMIN'))
        .send({ shiftId: 5, items: [{ unit_id: 1, qty: 1 }], payments: [{ method: 'BANK', amount: 10000 }] })
        .expect(403);

    await request(app).post('/api/payments/vietqr').set('Authorization', auth('CASHIER'))
        .send({ shiftId: 5, items: [{ unit_id: 1, qty: 1 }], payments: [{ method: 'BANK', amount: 10000.5 }] })
        .expect(400);
    await request(app).post('/api/payments/vietqr').set('Authorization', auth('CASHIER'))
        .send({ shiftId: 5, items: [{ unit_id: 1, qty: 1 }], payments: [{ method: 'CASH', amount: 10000 }] })
        .expect(400);
    await request(app).post('/api/payments/vietqr').set('Authorization', auth('CASHIER'))
        .send({ shiftId: 5, items: [{ unit_id: 1, qty: 1 }], payments: [{ method: 'BANK', amount: 5000 }, { method: 'BANK', amount: 5000 }] })
        .expect(400);

    delete process.env.VIETQR_ACCOUNT_NO;
    await request(app).post('/api/payments/vietqr').set('Authorization', auth('CASHIER'))
        .send({ shiftId: 5, items: [{ unit_id: 1, qty: 1 }], payments: [{ method: 'BANK', amount: 10000 }] })
        .expect(503);
});

test('GET /api/payments/vietqr/:orderId/status enforces cashier ownership and reports expiry', async () => {
    const expiredAt = new Date(Date.now() - 60_000);
    prisma.order.findFirst.mockResolvedValueOnce({
        id: 42n,
        orderCode: 'ORD42',
        status: 'PENDING_PAYMENT',
        total: '20000.00',
        payments: [{
            amount: '20000.00',
            status: 'PENDING',
            paymentCode: 'MMABCDEF1234',
            providerTxId: null,
            expiresAt: expiredAt,
            paidAt: null,
        }],
    });

    const own = await request(app)
        .get('/api/payments/vietqr/42/status')
        .set('Authorization', auth('CASHIER', 14))
        .expect(200);
    expect(own.body).toMatchObject({
        orderId: '42',
        status: 'PENDING_PAYMENT',
        paymentStatus: 'PENDING',
        paymentCode: 'MMABCDEF1234',
        isExpired: true,
    });
    expect(prisma.order.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 42n, cashierId: 14 },
    }));

    prisma.order.findFirst.mockResolvedValueOnce(null);
    await request(app)
        .get('/api/payments/vietqr/42/status')
        .set('Authorization', auth('CASHIER', 99))
        .expect(404);

    prisma.order.findFirst.mockResolvedValueOnce({
        id: 42n,
        orderCode: 'ORD42',
        status: 'COMPLETED',
        total: '20000.00',
        payments: [{
            amount: '20000.00',
            status: 'PAID',
            paymentCode: 'MMABCDEF1234',
            providerTxId: 'sepay:1',
            expiresAt: expiredAt,
            paidAt: new Date(),
        }],
    });
    const mgr = await request(app)
        .get('/api/payments/vietqr/42/status')
        .set('Authorization', auth('MANAGER', 1))
        .expect(200);
    expect(mgr.body.isExpired).toBe(false);
});

test('POST /api/payments/vietqr/:orderId/cancel restores FEFO stock and handles conflicts/ownership', async () => {
    tx.$queryRaw
        .mockResolvedValueOnce([{ id: 42n, cashier_id: 14, status: 'PENDING_PAYMENT' }])
        .mockResolvedValueOnce([{ id: 10, remaining_qty: 3 }]);
    tx.payment.findFirst.mockResolvedValueOnce({ id: 1n });
    tx.stockMovement.findMany.mockResolvedValueOnce([
        { productId: 7, batchId: 10, qtyChange: -2, unitCost: '6000.00' },
    ]);

    const res = await request(app)
        .post('/api/payments/vietqr/42/cancel')
        .set('Authorization', auth('CASHIER', 14))
        .send({ note: 'Khách đổi ý' })
        .expect(200);
    expect(res.body).toEqual({ orderId: '42', status: 'CANCELLED', restoredMovements: 1 });
    expect(tx.inventoryBatch.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { remainingQty: 5 } });
    expect(tx.stockMovement.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({
            type: 'RETURN',
            qtyChange: 2,
            referenceType: 'ORDER_CANCEL',
            referenceId: 42n,
            note: 'Khách đổi ý',
            createdBy: 14,
        })],
    });
    expect(tx.order.update).toHaveBeenCalledWith({ where: { id: 42n }, data: { status: 'CANCELLED' } });
    expect(tx.payment.updateMany).toHaveBeenCalledWith({ where: { orderId: 42n }, data: { status: 'CANCELLED' } });

    // Other cashier cannot cancel
    tx.$queryRaw.mockResolvedValueOnce([{ id: 42n, cashier_id: 14, status: 'PENDING_PAYMENT' }]);
    await request(app)
        .post('/api/payments/vietqr/42/cancel')
        .set('Authorization', auth('CASHIER', 99))
        .expect(404);

    // Completed order cannot be cancelled
    tx.$queryRaw.mockResolvedValueOnce([{ id: 42n, cashier_id: 14, status: 'COMPLETED' }]);
    tx.payment.findFirst.mockResolvedValueOnce({ id: 1n });
    await request(app)
        .post('/api/payments/vietqr/42/cancel')
        .set('Authorization', auth('CASHIER', 14))
        .expect(409);
});

test('POST /api/payments/vietqr/:orderId/confirm allows MANAGER/ADMIN fallback and blocks CASHIER', async () => {
    await request(app)
        .post('/api/payments/vietqr/42/confirm')
        .set('Authorization', auth('CASHIER'))
        .expect(403);

    tx.$queryRaw.mockResolvedValueOnce([{ id: 42n, order_code: 'ORD42', status: 'PENDING_PAYMENT' }]);
    tx.payment.findFirst.mockResolvedValueOnce({ id: 1n });
    const res = await request(app)
        .post('/api/payments/vietqr/42/confirm')
        .set('Authorization', auth('MANAGER', 2))
        .send({ referenceCode: 'FT999' })
        .expect(200);
    expect(res.body).toMatchObject({
        orderId: '42',
        orderCode: 'ORD42',
        status: 'COMPLETED',
        providerTxId: 'manual:FT999',
    });
    expect(tx.order.update).toHaveBeenCalledWith({ where: { id: 42n }, data: { status: 'COMPLETED' } });
    expect(tx.payment.update).toHaveBeenCalledWith({ where: { id: 1n }, data: { providerTxId: 'manual:FT999' } });

    tx.$queryRaw.mockResolvedValueOnce([{ id: 42n, order_code: 'ORD42', status: 'CANCELLED' }]);
    tx.payment.findFirst.mockResolvedValueOnce({ id: 1n });
    await request(app)
        .post('/api/payments/vietqr/42/confirm')
        .set('Authorization', auth('ADMIN', 1))
        .expect(409);
});

test('POST /api/payments/vietqr/webhook validates API key and completes matching bank-wrapped content', async () => {
    await request(app).post('/api/payments/vietqr/webhook').send({ id: 1, transferType: 'in', transferAmount: 20000 }).expect(401);
    await request(app).post('/api/payments/vietqr/webhook')
        .set('Authorization', 'Apikey wrong-key')
        .send({ id: 1, transferType: 'in', transferAmount: 20000 })
        .expect(401);

    expect(extractPaymentCode('MBVCB.123.mm4a7f9b2c1d.CT tu 123', 'MM')).toBe('MM4A7F9B2C1D');

    tx.payment.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 1n, orderId: 42n, amount: '20000.00', status: 'PENDING' });
    tx.$queryRaw.mockResolvedValueOnce([{ id: 42n, order_code: 'ORD42', status: 'PENDING_PAYMENT' }]);

    const res = await request(app)
        .post('/api/payments/vietqr/webhook')
        .set('Authorization', 'Apikey sepay-secret-key')
        .send({
            id: 92704,
            transferType: 'in',
            transferAmount: 20000,
            content: 'MBVCB.123.mm4a7f9b2c1d.CT tu NGUYEN VAN A',
            accountNumber: '0123456789',
        })
        .expect(200);
    expect(res.body).toMatchObject({
        success: true,
        orderId: '42',
        orderCode: 'ORD42',
        status: 'COMPLETED',
        providerTxId: 'sepay:92704',
    });

    delete process.env.VIETQR_WEBHOOK_SECRET;
    await request(app).post('/api/payments/vietqr/webhook')
        .set('Authorization', 'Apikey sepay-secret-key')
        .send({ id: 2, transferType: 'in', transferAmount: 20000 })
        .expect(503);
});

test('POST /api/payments/vietqr/webhook safely ignores invalid/duplicate/mismatched/cancelled events', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const send = (body) => request(app)
        .post('/api/payments/vietqr/webhook')
        .set('Authorization', 'Apikey sepay-secret-key')
        .send(body)
        .expect(200);

    expect((await send({ id: 1, transferType: 'out', transferAmount: 20000, content: 'MM4A7F9B2C1D' })).body.reason).toBe('not_incoming');
    expect((await send({ id: 2, transferType: 'in', transferAmount: 20000, content: 'MM4A7F9B2C1D', accountNumber: '999999' })).body.reason).toBe('account_mismatch');
    expect((await send({ id: 3, transferType: 'in', transferAmount: 20000, content: 'no code here' })).body.reason).toBe('no_payment_code');

    tx.payment.findUnique.mockResolvedValueOnce({ id: 1n });
    expect((await send({ id: 4, transferType: 'in', transferAmount: 20000, content: 'MM4A7F9B2C1D' })).body.reason).toBe('duplicate_transaction');

    tx.payment.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 1n, orderId: 42n, amount: '20000.00', status: 'PAID' });
    tx.$queryRaw.mockResolvedValueOnce([{ id: 42n, order_code: 'ORD42', status: 'COMPLETED' }]);
    expect((await send({ id: 5, transferType: 'in', transferAmount: 20000, content: 'MM4A7F9B2C1D' })).body.reason).toBe('already_paid');

    tx.payment.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 1n, orderId: 42n, amount: '20000.00', status: 'CANCELLED' });
    tx.$queryRaw.mockResolvedValueOnce([{ id: 42n, order_code: 'ORD42', status: 'CANCELLED' }]);
    expect((await send({ id: 6, transferType: 'in', transferAmount: 20000, content: 'MM4A7F9B2C1D' })).body.reason).toBe('order_cancelled');

    tx.payment.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 1n, orderId: 42n, amount: '20000.00', status: 'PENDING' });
    tx.$queryRaw.mockResolvedValueOnce([{ id: 42n, order_code: 'ORD42', status: 'PENDING_PAYMENT' }]);
    expect((await send({ id: 7, transferType: 'in', transferAmount: 19000, content: 'MM4A7F9B2C1D' })).body.reason).toBe('amount_mismatch');

    // Concurrent P2002 duplicate webhook
    prisma.$transaction.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
    expect((await send({ id: 8, transferType: 'in', transferAmount: 20000, content: 'MM4A7F9B2C1D' })).body.reason).toBe('duplicate_transaction');
    warnSpy.mockRestore();
});

test('expireOverdueVietQROrders cancels overdue orders and restores stock', async () => {
    prisma.payment.findMany.mockResolvedValueOnce([{ orderId: 42n }]);
    tx.$queryRaw
        .mockResolvedValueOnce([{ id: 42n, cashier_id: 14, status: 'PENDING_PAYMENT' }])
        .mockResolvedValueOnce([{ id: 10, remaining_qty: 3 }]);
    tx.payment.findFirst.mockResolvedValueOnce({ id: 1n });
    tx.stockMovement.findMany.mockResolvedValueOnce([
        { productId: 7, batchId: 10, qtyChange: -2, unitCost: '6000.00' },
    ]);

    const count = await expireOverdueVietQROrders();
    expect(count).toBe(1);
    expect(tx.order.update).toHaveBeenCalledWith({ where: { id: 42n }, data: { status: 'CANCELLED' } });
    expect(tx.inventoryBatch.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { remainingQty: 5 } });
});

test('closeShift rejects closing when a PENDING_PAYMENT VietQR order exists in the shift', async () => {
    tx.order.findFirst.mockResolvedValueOnce({ id: 42n });
    await expect(closeShift({ shiftId: 5, cashierId: 14, actualCash: 100000 }))
        .rejects.toMatchObject({ status: 409 });
    expect(tx.shift.update).not.toHaveBeenCalled();
});
