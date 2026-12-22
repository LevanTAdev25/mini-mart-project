const mockPrisma = {
    product: { findMany: jest.fn(), findFirst: jest.fn() },
    inventoryBatch: { findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    stockMovement: { findMany: jest.fn(), create: jest.fn(), createMany: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn((fn) => fn(mockPrisma)),
};
jest.mock('../src/config/prisma', () => mockPrisma);

const request = require('supertest');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/prisma');
const app = require('../src/app');
const { expireOverdueBatches } = require('../src/jobs/expiryWorker');

const secret = 'test-inventory-secret';
const previousSecret = process.env.JWT_SECRET;
const authHeader = (role = 'MANAGER', id = 5) => 'Bearer ' + jwt.sign({ id, role, tokenUse: 'access' }, secret);

beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation((fn) => fn(prisma));
    process.env.JWT_SECRET = secret;
});

afterAll(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
});

test('cashier is blocked from inventory management routes', async () => {
    await request(app).get('/api/inventory/batches').set('Authorization', authHeader('CASHIER')).expect(403);
    await request(app).get('/api/inventory/low-stock').set('Authorization', authHeader('CASHIER')).expect(403);
    await request(app).post('/api/inventory/adjust').set('Authorization', authHeader('CASHIER'))
        .send({ batchId: 1, type: 'DAMAGED', qtyChange: -1 }).expect(403);
    await request(app).get('/api/inventory/movements').set('Authorization', authHeader('CASHIER')).expect(403);
});

test('GET /api/inventory/batches filters expiring batches and paginates', async () => {
    prisma.inventoryBatch.findMany.mockResolvedValueOnce([
        {
            id: 10, batchCode: 'LO-1', productId: 1, importPrice: '8000.00',
            manufacturingDate: null, expiryDate: '2026-12-25', initialQty: 10, remainingQty: 4,
            status: 'ACTIVE', createdAt: '2026-12-01T00:00:00.000Z',
            product: { sku: 'W1', name: 'Water', baseUnit: 'bottle' },
        },
    ]);
    const res = await request(app).get('/api/inventory/batches?expiringInDays=7')
        .set('Authorization', authHeader()).expect(200);
    expect(res.body.rows[0]).toMatchObject({ id: 10, importPrice: '8000.00', remainingQty: 4, productSku: 'W1' });
    expect(prisma.inventoryBatch.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ status: 'ACTIVE', expiryDate: expect.any(Object) }),
    }));
});

test('GET /api/inventory/low-stock returns active products at or below threshold', async () => {
    const lowStockRows = [
        { id: 1, sku: 'W1', name: 'Water', base_unit: 'bottle', min_stock_threshold: 10, available_base_qty: 6 },
    ];
    prisma.$queryRaw.mockResolvedValueOnce(lowStockRows);
    const res = await request(app).get('/api/inventory/low-stock')
        .set('Authorization', authHeader()).expect(200);
    expect(res.body).toEqual(lowStockRows);
    const [strings] = prisma.$queryRaw.mock.calls[0];
    expect(strings.join('?')).toContain('HAVING COALESCE(SUM(b.remaining_qty), 0) <= p.min_stock_threshold');
});

test('POST /api/inventory/adjust requires note, validates direction, blocks expired increments, and writes EXPIRED on zero write-off', async () => {
    await request(app).post('/api/inventory/adjust').set('Authorization', authHeader())
        .send({ batchId: 10, type: 'DAMAGED', qtyChange: -1 }).expect(400);

    await request(app).post('/api/inventory/adjust').set('Authorization', authHeader())
        .send({ batchId: 10, type: 'DAMAGED', qtyChange: 2, note: 'Kiểm kê sai' }).expect(400);

    prisma.$queryRaw.mockResolvedValueOnce([{ id: 10, product_id: 1, remaining_qty: 2, import_price: '8000.00', status: 'EXPIRED', expiry_date: '2026-01-01' }]);
    await request(app).post('/api/inventory/adjust').set('Authorization', authHeader())
        .send({ batchId: 10, type: 'STOCKTAKE_ADJUST', qtyChange: 1, note: 'Kiểm kê dư' }).expect(400);

    prisma.$queryRaw.mockResolvedValueOnce([{ id: 10, product_id: 1, remaining_qty: 2, import_price: '8000.00', status: 'ACTIVE', expiry_date: null }]);
    await request(app).post('/api/inventory/adjust').set('Authorization', authHeader())
        .send({ batchId: 10, type: 'DAMAGED', qtyChange: -3, note: 'Hàng hỏng' }).expect(400);

    prisma.$queryRaw.mockResolvedValueOnce([{ id: 10, product_id: 1, remaining_qty: 10000, import_price: '8000.00', status: 'ACTIVE', expiry_date: null }]);
    await request(app).post('/api/inventory/adjust').set('Authorization', authHeader())
        .send({ batchId: 10, type: 'STOCKTAKE_ADJUST', qtyChange: 2147483646, note: 'Kiểm kê dư' }).expect(400);

    prisma.$queryRaw.mockResolvedValueOnce([{ id: 10, product_id: 1, remaining_qty: 5, import_price: '8000.00', status: 'ACTIVE', expiry_date: null }]);
    prisma.inventoryBatch.update.mockResolvedValueOnce({});
    prisma.stockMovement.create.mockResolvedValueOnce({});
    const ok = await request(app).post('/api/inventory/adjust').set('Authorization', authHeader())
        .send({ batchId: 10, type: 'EXPIRED_WRITEOFF', qtyChange: -5, note: 'Hết hạn' }).expect(200);
    expect(ok.body).toEqual({ batchId: 10, beforeQty: 5, afterQty: 0, status: 'EXPIRED' });
    expect(prisma.inventoryBatch.update).toHaveBeenCalledWith({
        where: { id: 10 },
        data: { remainingQty: 0, status: 'EXPIRED' },
    });
});

test('POST /api/inventory/import rejects expired date, handles duplicate batchCode, and stores unitCost', async () => {
    await request(app).post('/api/inventory/import').set('Authorization', authHeader())
        .send({ productId: 1, batchCode: 'LO-OLD', importPrice: 5000, expDate: '2020-01-01', qty: 5 })
        .expect(400);

    prisma.product.findFirst.mockResolvedValueOnce({ id: 1 });
    prisma.inventoryBatch.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
    await request(app).post('/api/inventory/import').set('Authorization', authHeader())
        .send({ productId: 1, batchCode: 'LO-DUP', importPrice: 5000, expDate: '2099-01-01', qty: 5 })
        .expect(409);

    prisma.product.findFirst.mockResolvedValueOnce({ id: 1 });
    prisma.inventoryBatch.create.mockResolvedValueOnce({ id: 77 });
    prisma.stockMovement.create.mockResolvedValueOnce({});
    await request(app).post('/api/inventory/import').set('Authorization', authHeader())
        .send({ productId: 1, batchCode: 'LO-OK', importPrice: 5000, expDate: '2099-01-01', qty: 10 })
        .expect(201, { batchId: 77 });
    expect(prisma.stockMovement.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ type: 'IMPORT', unitCost: '5000.00', batchId: 77 }),
    });
});

test('GET /api/inventory/movements serializes BigInt IDs and decimal unitCost', async () => {
    prisma.stockMovement.findMany.mockResolvedValueOnce([
        {
            id: 99n, productId: 1, product: { sku: 'W1', name: 'Water' },
            batchId: 10, batch: { batchCode: 'LO-1' }, type: 'DAMAGED',
            qtyChange: -2, beforeQty: 5, afterQty: 3,
            referenceType: 'ADJUSTMENT', referenceId: null, unitCost: '8000.00',
            note: 'Bể', createdBy: 5, creator: { username: 'mgr' },
            createdAt: '2026-12-10T00:00:00.000Z',
        },
    ]);
    const res = await request(app).get('/api/inventory/movements?type=DAMAGED')
        .set('Authorization', authHeader()).expect(200);
    expect(res.body.rows[0]).toMatchObject({ id: '99', referenceId: null, unitCost: '8000.00', createdByUsername: 'mgr' });
});

test('expireOverdueBatches marks overdue batches EXPIRED and writes EXPIRED_WRITEOFF movements', async () => {
    prisma.inventoryBatch.findMany.mockResolvedValueOnce([
        { id: 1, productId: 10, remainingQty: 4, importPrice: '5000.00' },
        { id: 2, productId: 11, remainingQty: 0, importPrice: '6000.00' },
    ]);
    prisma.inventoryBatch.updateMany.mockResolvedValueOnce({ count: 2 });
    prisma.stockMovement.createMany.mockResolvedValueOnce({ count: 1 });

    const count = await expireOverdueBatches();
    expect(count).toBe(2);
    expect(prisma.inventoryBatch.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [1, 2] }, status: 'ACTIVE' },
        data: { status: 'EXPIRED', remainingQty: 0 },
    });
    expect(prisma.stockMovement.createMany).toHaveBeenCalledWith({
        data: [{
            productId: 10,
            batchId: 1,
            type: 'EXPIRED_WRITEOFF',
            qtyChange: -4,
            beforeQty: 4,
            afterQty: 0,
            referenceType: 'EXPIRY_JOB',
            unitCost: '5000.00',
            note: 'Tự động hủy lô hết hạn',
        }],
    });
});
