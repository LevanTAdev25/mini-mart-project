const mockPrisma = {
    order: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    stockMovement: { findMany: jest.fn(), createMany: jest.fn() },
    inventoryBatch: { update: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn((fn) => fn(mockPrisma)),
};
jest.mock('../src/config/prisma', () => mockPrisma);

const request = require('supertest');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/prisma');
const app = require('../src/app');

const previousSecret = process.env.JWT_SECRET;
beforeAll(() => { process.env.JWT_SECRET = 'test-orders'; });
beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation((fn) => fn(prisma));
});
afterAll(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
});

function get(path, role = 'CASHIER', id = 14) {
    const token = jwt.sign({ id, role, tokenUse: 'access' }, process.env.JWT_SECRET);
    return request(app).get('/api/orders' + path).set('Authorization', 'Bearer ' + token);
}

const sampleOrder = (overrides = {}) => ({
    id: 42n,
    orderCode: 'ORD42',
    createdAt: new Date('2026-12-19T03:00:00.000Z'),
    cashierId: 14,
    shiftId: 7,
    status: 'COMPLETED',
    subtotal: '20.00',
    discountTotal: '0.00',
    total: '20.00',
    ...overrides,
});

test.each(['', '/42'])('protects order route %s', async path => {
    await request(app).get('/api/orders' + path).expect(401);
    await get(path, 'OTHER').expect(403);
    await get(path, 'CASHIER', null).expect(401);
    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(prisma.order.findFirst).not.toHaveBeenCalled();
});

test('cashier history uses inclusive VN dates and fetches an extra row for pagination', async () => {
    prisma.order.findMany.mockResolvedValueOnce([
        sampleOrder({ id: 42n }),
        sampleOrder({ id: 41n }),
    ]);
    const result = await get('?from=2026-12-19&to=2026-12-19&page=2&pageSize=1').expect(200);
    expect(prisma.order.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: {
            cashierId: 14,
            createdAt: {
                gte: new Date('2026-12-19T00:00:00+07:00'),
                lt: new Date('2026-12-20T00:00:00+07:00'),
            },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 1,
        take: 2,
    }));
    expect(result.body).toEqual({
        rows: [expect.objectContaining({ orderId: '42', orderCode: 'ORD42', total: '20.00' })],
        page: 2,
        pageSize: 1,
        hasMore: true,
    });
});

test.each(['MANAGER', 'ADMIN'])('%s can view all cashiers with default pagination', async role => {
    prisma.order.findMany.mockResolvedValueOnce([]);
    const result = await get('', role).expect(200);
    expect(prisma.order.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: {},
        skip: 0,
        take: 21,
    }));
    expect(result.body).toEqual({ rows: [], page: 1, pageSize: 20, hasMore: false });
});

test.each(['?page=0', '?pageSize=101', '?from=2026-02-29', '?to=0000-01-01',
    '?from=2026-12-20&to=2026-12-19', '?cashierId=15', '/0', '/abc', '/9223372036854775808'])(
    'rejects invalid order request %s', async path => {
        await get(path).expect(400);
        expect(prisma.order.findMany).not.toHaveBeenCalled();
        expect(prisma.order.findFirst).not.toHaveBeenCalled();
    }
);

test('cashier cannot distinguish other cashiers’ orders from missing orders', async () => {
    prisma.order.findFirst.mockResolvedValueOnce(null);
    await get('/42').expect(404);
    expect(prisma.order.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 42n, cashierId: 14 },
    }));
});

test('order details preserve BIGINT IDs and decimal amounts', async () => {
    const bigId = 9223372036854775807n;
    prisma.order.findFirst.mockResolvedValueOnce(sampleOrder({
        id: bigId,
        subtotal: '12.30',
        total: '12.30',
        items: [{
            productId: 1,
            product: { name: 'Nước suối' },
            unitId: 2,
            unit: { unitName: 'chai' },
            qty: 1,
            baseQty: 1,
            unitPrice: '12.30',
            lineTotal: '12.30',
        }],
        payments: [{ method: 'BANK', amount: '12.30' }],
    }));

    const result = await get('/' + bigId.toString(), 'MANAGER').expect(200);
    expect(result.body).toEqual({
        orderId: '9223372036854775807',
        orderCode: 'ORD42',
        createdAt: '2026-12-19T03:00:00.000Z',
        cashierId: 14,
        shiftId: 7,
        status: 'COMPLETED',
        subtotal: '12.30',
        discountTotal: '0.00',
        discountReason: null,
        total: '12.30',
        refundMethod: null,
        refundShiftId: null,
        refundedBy: null,
        refundedAt: null,
        items: [{
            productId: 1,
            productName: 'Nước suối',
            unitId: 2,
            unitName: 'chai',
            qty: 1,
            baseQty: 1,
            unitPrice: '12.30',
            lineTotal: '12.30',
        }],
        payments: [{ method: 'BANK', amount: '12.30' }],
    });
    expect(prisma.order.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: bigId },
    }));
});

test('GET /api/orders supports shiftId and status filters', async () => {
    prisma.order.findMany.mockResolvedValueOnce([]);
    await get('?shiftId=7&status=REFUNDED', 'MANAGER').expect(200);
    expect(prisma.order.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { shiftId: 7, status: 'REFUNDED' },
    }));
});

test('POST /api/orders/:id/return validates refundMethod, refundShiftId, note, and restores original batches', async () => {
    const post = (path, role = 'MANAGER', body = {}) => {
        const token = jwt.sign({ id: 14, role, tokenUse: 'access' }, process.env.JWT_SECRET);
        return request(app).post('/api/orders' + path).set('Authorization', 'Bearer ' + token).send(body);
    };

    await post('/42/return', 'CASHIER', { note: 'Khách đổi ý', refundMethod: 'BANK' }).expect(403);
    // Missing note or CASH without refundShiftId
    await post('/42/return', 'MANAGER', { refundMethod: 'BANK' }).expect(400);
    await post('/42/return', 'MANAGER', { note: 'Khách đổi ý', refundMethod: 'CASH' }).expect(400);

    // CASH refund with closed/foreign shift rejected
    prisma.$queryRaw.mockResolvedValueOnce([]);
    await post('/42/return', 'MANAGER', { note: 'Khách đổi ý', refundMethod: 'CASH', refundShiftId: 9 }).expect(400);

    prisma.$queryRaw.mockResolvedValueOnce([]);
    await post('/42/return', 'MANAGER', { note: 'Khách đổi ý', refundMethod: 'BANK' }).expect(404);

    prisma.$queryRaw.mockResolvedValueOnce([{ id: 42n, status: 'REFUNDED' }]);
    await post('/42/return', 'MANAGER', { note: 'Khách đổi ý', refundMethod: 'BANK' }).expect(409);

    prisma.$queryRaw
        .mockResolvedValueOnce([{ id: 9 }])
        .mockResolvedValueOnce([{ id: 42n, status: 'COMPLETED' }])
        .mockResolvedValueOnce([{ id: 10, remaining_qty: 1 }]);
    prisma.stockMovement.findMany.mockResolvedValueOnce([
        { productId: 7, batchId: 10, qtyChange: -2, unitCost: '0.05' },
    ]);
    prisma.inventoryBatch.update.mockResolvedValueOnce({});
    prisma.stockMovement.createMany.mockResolvedValueOnce({ count: 1 });
    prisma.order.update.mockResolvedValueOnce({});

    const res = await post('/42/return', 'MANAGER', { note: 'Khách đổi ý', refundMethod: 'CASH', refundShiftId: 9 }).expect(200);
    expect(res.body).toEqual({
        orderId: '42',
        status: 'REFUNDED',
        refundMethod: 'CASH',
        refundShiftId: 9,
        restoredMovements: 1,
    });
    expect(prisma.inventoryBatch.update).toHaveBeenCalledWith({
        where: { id: 10 },
        data: { remainingQty: 3 },
    });
    expect(prisma.stockMovement.createMany).toHaveBeenCalledWith({
        data: [{
            productId: 7,
            batchId: 10,
            type: 'RETURN',
            qtyChange: 2,
            beforeQty: 1,
            afterQty: 3,
            referenceType: 'ORDER_RETURN',
            referenceId: 42n,
            unitCost: '0.05',
            note: 'Khách đổi ý',
            createdBy: 14,
        }],
    });
    expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: 42n },
        data: expect.objectContaining({
            status: 'REFUNDED',
            refundMethod: 'CASH',
            refundShiftId: 9,
            refundedBy: 14,
            refundedAt: expect.any(Date),
        }),
    });
});
