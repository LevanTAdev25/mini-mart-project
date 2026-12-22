jest.mock('../src/config/prisma', () => ({
    $transaction: jest.fn(),
    product: { findMany: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
    productUnit: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
    inventoryBatch: { groupBy: jest.fn(), aggregate: jest.fn() },
    shift: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    order: { aggregate: jest.fn(), findFirst: jest.fn() },
    payment: { aggregate: jest.fn() },
}));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/prisma');
const app = require('../src/app');

const secret = 'test-access-token-secret';
const previousSecret = process.env.JWT_SECRET;
const authorization = (role) => 'Bearer ' + jwt.sign({ id: 14, role }, secret);
const product = {
    sku: 'WATER500',
    name: 'Water',
    base_unit: 'bottle',
    units: [{ unit_name: 'bottle', conversion_rate: 1, price: 10000 }],
};

beforeEach(() => {
    jest.resetAllMocks();
    process.env.JWT_SECRET = secret;
});

afterAll(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
});

test('a manager can create a product with its selling unit', async () => {
    const unitRecord = { id: 8, unitName: 'bottle', conversionRate: 1, barcode: null, price: '10000.00' };
    prisma.product.create.mockResolvedValueOnce({
        id: 3, sku: product.sku, name: product.name, baseUnit: product.base_unit, units: [unitRecord],
    });

    const response = await request(app).post('/api/products')
        .set('Authorization', authorization('MANAGER')).send(product).expect(201);
    expect(response.body).toEqual({
        id: 3,
        sku: product.sku,
        name: product.name,
        base_unit: product.base_unit,
        min_stock_threshold: 0,
        available_base_qty: 0,
        units: [{ id: 8, unit_name: 'bottle', conversion_rate: 1, barcode: null, price: '10000.00' }],
    });
});

test('a duplicate barcode returns a conflict', async () => {
    const duplicate = Object.assign(new Error('duplicate'), { code: 'P2002', meta: { target: ['barcode'] } });
    prisma.product.create.mockRejectedValueOnce(duplicate);

    await request(app).post('/api/products')
        .set('Authorization', authorization('MANAGER')).send(product).expect(409);
});

test('a cashier cannot create a product', async () => {
    await request(app).post('/api/products')
        .set('Authorization', authorization('CASHIER')).send(product).expect(403);
    expect(prisma.product.create).not.toHaveBeenCalled();
});

test('POST /api/products rejects NUL bytes with 400 before hitting Prisma', async () => {
    const bad = {
        ...product,
        units: [{ unit_name: 'bad\u0000unit', conversion_rate: 1, price: 10000 }],
    };
    await request(app).post('/api/products')
        .set('Authorization', authorization('MANAGER')).send(bad).expect(400);
    expect(prisma.product.create).not.toHaveBeenCalled();
});

test('POST /api/products requires at least one unit with conversion_rate = 1', async () => {
    const noBase = {
        ...product,
        units: [{ unit_name: 'pack', conversion_rate: 6, price: 55000 }],
    };
    await request(app).post('/api/products')
        .set('Authorization', authorization('MANAGER')).send(noBase).expect(400);
    expect(prisma.product.create).not.toHaveBeenCalled();
});

test('a manager can clear a unit barcode and set its price to zero', async () => {
    prisma.productUnit.update.mockResolvedValueOnce({
        id: 8, unitName: 'bottle', conversionRate: 1, barcode: null, price: '0.00',
    });
    const response = await request(app).patch('/api/products/3/units/8')
        .set('Authorization', authorization('MANAGER')).send({ barcode: null, price: 0 }).expect(200);

    expect(response.body).toEqual({ id: 8, unit_name: 'bottle', conversion_rate: 1, barcode: null, price: '0.00' });
    expect(prisma.productUnit.update).toHaveBeenCalledWith({
        where: { id: 8, productId: 3 },
        data: { barcode: null, price: '0.00' },
        select: { id: true, unitName: true, conversionRate: true, barcode: true, price: true },
    });
});

test('a manager can stop selling a product without deleting it', async () => {
    prisma.product.update.mockResolvedValueOnce({
        id: 3, sku: 'WATER500', name: 'Water', baseUnit: 'bottle', isActive: false,
    });
    const response = await request(app).patch('/api/products/3')
        .set('Authorization', authorization('MANAGER')).send({ is_active: false }).expect(200);
    expect(response.body).toMatchObject({ id: 3, is_active: false });
    expect(prisma.product.update).toHaveBeenCalledWith({
        where: { id: 3 },
        data: { isActive: false },
        select: { id: true, sku: true, name: true, baseUnit: true, minStockThreshold: true, isActive: true },
    });
});

test('a manager can update min_stock_threshold and add a new selling unit', async () => {
    prisma.product.update.mockResolvedValueOnce({
        id: 3, sku: 'WATER500', name: 'Water', baseUnit: 'bottle', minStockThreshold: 10, isActive: true,
    });
    const updated = await request(app).patch('/api/products/3')
        .set('Authorization', authorization('MANAGER')).send({ min_stock_threshold: 10 }).expect(200);
    expect(updated.body).toMatchObject({ id: 3, min_stock_threshold: 10 });

    const newUnit = { id: 9, unitName: 'pack', conversionRate: 6, barcode: '8930001', price: '55000.00' };
    prisma.product.findUnique.mockResolvedValueOnce({ id: 3 });
    prisma.productUnit.create.mockResolvedValueOnce(newUnit);
    const added = await request(app).post('/api/products/3/units')
        .set('Authorization', authorization('MANAGER'))
        .send({ unit_name: 'pack', conversion_rate: 6, barcode: '8930001', price: 55000 })
        .expect(201);
    expect(added.body).toEqual({
        id: 9, unit_name: 'pack', conversion_rate: 6, barcode: '8930001', price: '55000.00',
    });

    prisma.product.findUnique.mockResolvedValueOnce(null);
    await request(app).post('/api/products/999/units')
        .set('Authorization', authorization('MANAGER'))
        .send({ unit_name: 'pack', conversion_rate: 6, price: 55000 })
        .expect(404);

    prisma.product.findUnique.mockResolvedValueOnce({ id: 3 });
    prisma.productUnit.create.mockRejectedValueOnce(
        Object.assign(new Error('dup'), { code: 'P2002', meta: { target: ['barcode'] } })
    );
    await request(app).post('/api/products/3/units')
        .set('Authorization', authorization('MANAGER'))
        .send({ unit_name: 'pack', conversion_rate: 6, barcode: '8930001', price: 55000 })
        .expect(409);
});

test('a cashier can look up an active selling unit by barcode', async () => {
    prisma.productUnit.findFirst.mockResolvedValueOnce({
        id: 8,
        unitName: 'bottle',
        conversionRate: 1,
        barcode: '000123',
        price: '10000.00',
        product: {
            id: 3,
            sku: 'WATER500',
            name: 'Water',
            baseUnit: 'bottle',
            minStockThreshold: 0,
        },
    });
    prisma.inventoryBatch.aggregate.mockResolvedValueOnce({ _sum: { remainingQty: 12 } });
    const response = await request(app).get('/api/products/barcode/000123')
        .set('Authorization', authorization('CASHIER')).expect(200);
    expect(response.body).toMatchObject({
        id: 3,
        available_base_qty: 12,
        unit: { id: 8, barcode: '000123' },
    });
    expect(prisma.productUnit.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { barcode: '000123', product: { isActive: true } },
    }));
});

test('the catalog returns available stock for products, including those out of stock', async () => {
    prisma.product.findMany.mockResolvedValueOnce([
        {
            id: 3, sku: 'A', name: 'A', baseUnit: 'bottle', minStockThreshold: 0,
            units: [
                { id: 8, unitName: 'bottle', conversionRate: 1, barcode: null, price: '10000.00' },
                { id: 9, unitName: 'pack', conversionRate: 6, barcode: null, price: '55000.00' },
            ],
        },
        {
            id: 4, sku: 'B', name: 'B', baseUnit: 'can', minStockThreshold: 0,
            units: [{ id: 10, unitName: 'can', conversionRate: 1, barcode: null, price: '12000.00' }],
        },
    ]);
    prisma.inventoryBatch.groupBy.mockResolvedValueOnce([
        { productId: 3, _sum: { remainingQty: 12 } },
    ]);

    const response = await request(app).get('/api/products').set('Authorization', authorization('CASHIER')).expect(200);
    expect(response.body).toMatchObject({ page: 1, pageSize: 20, hasMore: false });
    expect(response.body.rows.map((p) => ({ id: p.id, available_base_qty: p.available_base_qty, rates: p.units.map((u) => u.conversion_rate) })))
        .toEqual([
            { id: 3, available_base_qty: 12, rates: [1, 6] },
            { id: 4, available_base_qty: 0, rates: [1] },
        ]);
    expect(prisma.product.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { isActive: true },
        skip: 0,
        take: 21,
    }));
});

test('GET /api/products supports search and pagination', async () => {
    prisma.product.findMany.mockResolvedValueOnce([
        { id: 3, sku: 'W1', name: 'Water', baseUnit: 'bottle', minStockThreshold: 0, units: [] },
        { id: 4, sku: 'W2', name: 'Water Gas', baseUnit: 'bottle', minStockThreshold: 0, units: [] },
    ]);
    prisma.inventoryBatch.groupBy.mockResolvedValueOnce([]);
    const response = await request(app).get('/api/products?search=water&page=2&pageSize=1')
        .set('Authorization', authorization('CASHIER')).expect(200);
    expect(response.body).toMatchObject({ page: 2, pageSize: 1, hasMore: true });
    expect(response.body.rows).toHaveLength(1);
    expect(prisma.product.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: {
            isActive: true,
            OR: [
                { name: { contains: 'water', mode: 'insensitive' } },
                { sku: { contains: 'water', mode: 'insensitive' } },
            ],
        },
        skip: 1,
        take: 2,
    }));
});

test.each([['CASHIER', true], ['ADMIN', false], ['MANAGER', false]])('%s can list products with is_active=%s', async (role, active) => {
    prisma.product.findMany.mockResolvedValueOnce([
        { id: 3, sku: 'A', name: 'A', baseUnit: 'bottle', minStockThreshold: 0, units: [] },
    ]);
    prisma.inventoryBatch.groupBy.mockResolvedValueOnce([]);
    await request(app).get('/api/products').query({ is_active: active })
        .set('Authorization', authorization(role)).expect(200);
    expect(prisma.product.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { isActive: active },
    }));
});

test('a cashier cannot list inactive products', async () => {
    await request(app).get('/api/products?is_active=false')
        .set('Authorization', authorization('CASHIER')).expect(403);
    expect(prisma.product.findMany).not.toHaveBeenCalled();
});

test.each(['all', '', 'true&is_active=false'])('rejects invalid is_active=%s', async (value) => {
    await request(app).get('/api/products?is_active=' + value)
        .set('Authorization', authorization('MANAGER')).expect(400);
    expect(prisma.product.findMany).not.toHaveBeenCalled();
});

test('the current shift lookup uses the ID of the signed-in cashier', async () => {
    const openedAt = '2026-12-08T02:00:00.000Z';
    prisma.shift.findFirst
        .mockResolvedValueOnce({ id: 7, openingCash: '2000.00', openedAt })
        .mockResolvedValueOnce(null);
    prisma.payment.aggregate.mockResolvedValueOnce({ _sum: { amount: null } });
    prisma.order.aggregate.mockResolvedValueOnce({ _sum: { total: null } });

    const path = '/api/shifts/current?cashierId=99';
    const authorizationHeader = authorization('CASHIER');
    const response = await request(app).get(path).set('Authorization', authorizationHeader).expect(200);
    expect(response.body).toEqual({ shiftId: 7, openingCash: 2000, expectedCash: 2000, openedAt });
    expect(prisma.shift.findFirst).toHaveBeenCalledWith({
        where: { cashierId: 14, status: 'OPEN' },
        select: { id: true, openingCash: true, openedAt: true },
    });

    const empty = await request(app).get(path).set('Authorization', authorizationHeader).expect(200);
    expect(empty.body).toBeNull();
});

test.each([
    ['cash', '55000.00', 155000],
    ['bank transfer', '0.00', 100000],
    ['split cash and bank transfer', '20000.00', 120000],
])('current shift and close shift agree for a %s sale', async (_method, cashRevenue, expectedCash) => {
    const openedAt = '2026-12-08T02:00:00.000Z';
    prisma.shift.findFirst.mockResolvedValueOnce({ id: 7, openingCash: '100000.00', openedAt });
    prisma.payment.aggregate.mockResolvedValueOnce({ _sum: { amount: cashRevenue } });
    prisma.order.aggregate.mockResolvedValueOnce({ _sum: { total: '0.00' } });

    const tx = {
        $queryRaw: jest.fn().mockResolvedValueOnce([{ id: 7, opening_cash: '100000.00' }]),
        order: {
            findFirst: jest.fn().mockResolvedValueOnce(null),
            aggregate: jest.fn().mockResolvedValueOnce({ _sum: { total: '0.00' } }),
        },
        payment: { aggregate: jest.fn().mockResolvedValueOnce({ _sum: { amount: cashRevenue } }) },
        shift: { update: jest.fn().mockResolvedValueOnce({}) },
    };
    prisma.$transaction.mockImplementationOnce((fn) => fn(tx));
    const token = authorization('CASHIER');

    await request(app).get('/api/shifts/current').set('Authorization', token)
        .expect(200, { shiftId: 7, openingCash: 100000, expectedCash, openedAt });
    await request(app).post('/api/shifts/close').set('Authorization', token)
        .send({ shiftId: 7, actualCash: expectedCash })
        .expect(200, { expected: expectedCash, actual: expectedCash, variance: 0 });

    const cashWhere = { method: 'CASH', order: { shiftId: 7, status: { in: ['COMPLETED', 'REFUNDED'] } } };
    expect(prisma.payment.aggregate).toHaveBeenCalledWith({ _sum: { amount: true }, where: cashWhere });
    expect(tx.payment.aggregate).toHaveBeenCalledWith({ _sum: { amount: true }, where: cashWhere });
});

test('ADMIN cannot open, close, or read current shift but can force-close an open shift', async () => {
    const admin = authorization('ADMIN');
    await request(app).get('/api/shifts/current').set('Authorization', admin).expect(403);
    await request(app).post('/api/shifts/open').set('Authorization', admin).send({ openingCash: 0 }).expect(403);
    await request(app).post('/api/shifts/close').set('Authorization', admin).send({ shiftId: 7, actualCash: 0 }).expect(403);

    // force-close requires note
    await request(app).post('/api/shifts/7/force-close').set('Authorization', admin)
        .send({ actualCash: 100000 }).expect(400);

    const tx = {
        $queryRaw: jest.fn().mockResolvedValueOnce([{ id: 7, opening_cash: '100000.00' }]),
        order: {
            findFirst: jest.fn().mockResolvedValueOnce(null),
            aggregate: jest.fn().mockResolvedValueOnce({ _sum: { total: '0.00' } }),
        },
        payment: { aggregate: jest.fn().mockResolvedValueOnce({ _sum: { amount: '0.00' } }) },
        shift: { update: jest.fn().mockResolvedValueOnce({}) },
    };
    prisma.$transaction.mockImplementationOnce((fn) => fn(tx));
    const res = await request(app).post('/api/shifts/7/force-close').set('Authorization', admin)
        .send({ actualCash: 100000, note: 'Thu ngân nghỉ đột xuất' }).expect(200);
    expect(res.body).toEqual({ shiftId: 7, expected: 100000, actual: 100000, variance: 0, status: 'CLOSED', closedBy: 14 });
    expect(tx.shift.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: expect.objectContaining({ closedBy: 14, note: 'Thu ngân nghỉ đột xuất', status: 'CLOSED' }),
    });
});

test('cashier history defaults to all statuses and only their own shifts', async () => {
    const openedAt = '2026-12-08T02:00:00.000Z';
    prisma.shift.findMany.mockResolvedValueOnce([{
        id: 7, cashierId: 14, cashier: { username: 'cashier' }, status: 'OPEN',
        openingCash: '100000.00', expectedCash: null, actualCash: null, variance: null,
        note: null, openedAt, closedAt: null,
    }]);

    await request(app).get('/api/shifts/history').set('Authorization', authorization('CASHIER'))
        .expect(200, {
            rows: [{
                shiftId: 7, cashierId: 14, cashierUsername: 'cashier', status: 'OPEN', openingCash: '100000.00',
                expected: null, actual: null, variance: null, note: null, openedAt, closedAt: null,
                closedBy: null, approvedBy: null, approvedAt: null, approvalNote: null,
            }],
            page: 1, pageSize: 20, hasMore: false,
        });
    expect(prisma.shift.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { cashierId: 14 },
        take: 21,
        skip: 0,
    }));
});

test('a manager can filter history by cashier and status and request the next page', async () => {
    const base = {
        cashierId: 3, cashier: { username: 'cashier' }, status: 'PENDING_APPROVAL',
        openingCash: '100000.00', expectedCash: '120000.00', actualCash: '110000.00',
        variance: '-10000.00', note: 'note', openedAt: '2026-12-08T02:00:00.000Z', closedAt: null,
    };
    prisma.shift.findMany
        .mockResolvedValueOnce([{ ...base, id: 7 }, { ...base, id: 6 }])
        .mockResolvedValueOnce([]);
    const manager = authorization('MANAGER');

    const res = await request(app).get('/api/shifts/history?cashierId=3&status=PENDING_APPROVAL&page=2&pageSize=1')
        .set('Authorization', manager).expect(200);
    expect(res.body).toMatchObject({ page: 2, pageSize: 1, hasMore: true });
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0].shiftId).toBe(7);
    expect(prisma.shift.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
        where: { cashierId: 3, status: 'PENDING_APPROVAL' },
        take: 2,
        skip: 1,
    }));

    await request(app).get('/api/shifts/history?status=CLOSED').set('Authorization', manager)
        .expect(200, { rows: [], page: 1, pageSize: 20, hasMore: false });
    expect(prisma.shift.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
        where: { status: 'CLOSED' },
        take: 21,
        skip: 0,
    }));
});

test('shift history prevents access outside the authorized role and cashier scope', async () => {
    await request(app).get('/api/shifts/history').expect(401);
    await request(app).get('/api/shifts/history').set('Authorization', authorization('OTHER')).expect(403);
    await request(app).get('/api/shifts/history?cashierId=3')
        .set('Authorization', authorization('CASHIER')).expect(403);
    const tokenWithoutId = jwt.sign({ role: 'CASHIER', tokenUse: 'access' }, secret);
    await request(app).get('/api/shifts/history').set('Authorization', 'Bearer ' + tokenWithoutId).expect(401);
    expect(prisma.shift.findMany).not.toHaveBeenCalled();

    prisma.shift.findMany.mockResolvedValueOnce([]);
    await request(app).get('/api/shifts/history').set('Authorization', authorization('ADMIN')).expect(200);
});

test.each(['status=UNKNOWN', 'page=0', 'pageSize=101', 'cashierId=0'])('shift history rejects %s', async query => {
    await request(app).get(`/api/shifts/history?${query}`).set('Authorization', authorization('MANAGER')).expect(400);
    expect(prisma.shift.findMany).not.toHaveBeenCalled();
});

test('a manager can review cash discrepancies and approve another cashier shift, not their own', async () => {
    const closedAt = '2026-12-08T10:00:00.000Z';
    prisma.shift.findMany.mockResolvedValueOnce([{
        id: 7, cashierId: 3, cashier: { username: 'cashier' }, expectedCash: '120000.00',
        actualCash: '110000.00', variance: '-10000.00', note: 'Cash short at closing', closedAt,
    }]);
    const manager = authorization('MANAGER');

    const list = await request(app).get('/api/shifts/pending').set('Authorization', manager).expect(200);
    expect(list.body).toEqual([{
        shiftId: 7, cashierId: 3, cashierUsername: 'cashier', expected: '120000.00',
        actual: '110000.00', variance: '-10000.00', note: 'Cash short at closing', closedAt,
    }]);
    expect(prisma.shift.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { status: 'PENDING_APPROVAL' },
    }));

    // Self-approval blocked with 403
    const selfTx = {
        shift: {
            findUnique: jest.fn().mockResolvedValueOnce({ id: 7, cashierId: 14, status: 'PENDING_APPROVAL' }),
            update: jest.fn(),
        },
    };
    prisma.$transaction.mockImplementationOnce((fn) => fn(selfTx));
    await request(app).post('/api/shifts/approve')
        .set('Authorization', manager).send({ shiftId: 7 }).expect(403);
    expect(selfTx.shift.update).not.toHaveBeenCalled();

    // Approving another user's shift records approver audit fields
    const okTx = {
        shift: {
            findUnique: jest.fn().mockResolvedValueOnce({ id: 7, cashierId: 3, status: 'PENDING_APPROVAL' }),
            update: jest.fn().mockResolvedValueOnce({}),
        },
    };
    prisma.$transaction.mockImplementationOnce((fn) => fn(okTx));
    const approval = await request(app).post('/api/shifts/approve')
        .set('Authorization', manager).send({ shiftId: 7, note: 'Đã kiểm đếm' }).expect(200);
    expect(approval.body).toMatchObject({ shiftId: 7, status: 'CLOSED', approvedBy: 14, approvalNote: 'Đã kiểm đếm' });
    expect(okTx.shift.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: expect.objectContaining({ status: 'CLOSED', approvedBy: 14, approvalNote: 'Đã kiểm đếm' }),
    });
});

test('CASHIER cannot view or approve pending shifts, while ADMIN can', async () => {
    const cashier = authorization('CASHIER');
    await request(app).get('/api/shifts/pending').set('Authorization', cashier).expect(403);
    await request(app).post('/api/shifts/approve').set('Authorization', cashier).send({ shiftId: 7 }).expect(403);
    expect(prisma.shift.findMany).not.toHaveBeenCalled();

    const admin = authorization('ADMIN');
    prisma.shift.findMany.mockResolvedValueOnce([]);
    const okTx = {
        shift: {
            findUnique: jest.fn().mockResolvedValueOnce({ id: 7, cashierId: 3, status: 'PENDING_APPROVAL' }),
            update: jest.fn().mockResolvedValueOnce({}),
        },
    };
    prisma.$transaction.mockImplementationOnce((fn) => fn(okTx));
    await request(app).get('/api/shifts/pending').set('Authorization', admin).expect(200, []);
    const approved = await request(app).post('/api/shifts/approve').set('Authorization', admin).send({ shiftId: 7 })
        .expect(200);
    expect(approved.body).toMatchObject({ shiftId: 7, status: 'CLOSED', approvedBy: 14 });
});

test('shift approval requires authentication and a valid shift ID', async () => {
    await request(app).post('/api/shifts/approve').send({ shiftId: 7 }).expect(401);
    await request(app).post('/api/shifts/approve')
        .set('Authorization', authorization('MANAGER')).send({ shiftId: 0 }).expect(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
});

test.each([[null, 404], [{ id: 7, cashierId: 3, status: 'CLOSED' }, 409]])('approval handles invalid state when shift lookup returns %p',
    async (existing, expectedStatus) => {
        const tx = {
            shift: {
                findUnique: jest.fn().mockResolvedValueOnce(existing),
                update: jest.fn(),
            },
        };
        prisma.$transaction.mockImplementationOnce((fn) => fn(tx));
        await request(app).post('/api/shifts/approve')
            .set('Authorization', authorization('MANAGER')).send({ shiftId: 7 }).expect(expectedStatus);
    });
