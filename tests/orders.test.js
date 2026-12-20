jest.mock('../src/config/prisma', () => ({
    order: { findMany: jest.fn(), findFirst: jest.fn() },
}));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/prisma');
const app = require('../src/app');

const previousSecret = process.env.JWT_SECRET;
beforeAll(() => { process.env.JWT_SECRET = 'test-orders'; });
beforeEach(() => jest.resetAllMocks());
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
        total: '12.30',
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
