jest.mock('../src/config/db', () => ({ query: jest.fn() }));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const pool = require('../src/config/db');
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

test.each(['', '/42'])('protects order route %s', async path => {
    await request(app).get('/api/orders' + path).expect(401);
    await get(path, 'OTHER').expect(403);
    await get(path, 'CASHIER', null).expect(401);
    expect(pool.query).not.toHaveBeenCalled();
});

test('cashier history uses inclusive dates and fetches an extra row for pagination', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ orderId: '42' }, { orderId: '41' }] });
    const result = await get('?from=2026-12-19&to=2026-12-19&page=2&pageSize=1').expect(200);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('o.cashier_id = $1'),
        [14, '2026-12-19', '2026-12-19', 2, 1]);
    expect(result.body).toEqual({ rows: [{ orderId: '42' }], page: 2, pageSize: 1, hasMore: true });
});

test.each(['MANAGER', 'ADMIN'])('%s can view all cashiers with default pagination', async role => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    const result = await get('', role).expect(200);
    expect(pool.query).toHaveBeenCalledWith(expect.any(String), [null, undefined, undefined, 21, 0]);
    expect(result.body).toEqual({ rows: [], page: 1, pageSize: 20, hasMore: false });
});

test.each(['?page=0', '?pageSize=101', '?from=2026-02-29', '?to=0000-01-01',
    '?from=2026-12-20&to=2026-12-19', '?cashierId=15', '/0', '/abc', '/9223372036854775808'])(
    'rejects invalid order request %s', async path => {
        await get(path).expect(400);
        expect(pool.query).not.toHaveBeenCalled();
    }
);

test('cashier cannot distinguish other cashiers’ orders from missing orders', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    await get('/42').expect(404);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('o.cashier_id = $1'), [14, '42']);
});

test('order details preserve BIGINT IDs and decimal amounts', async () => {
    const order = {
        orderId: '9223372036854775807', total: '12.30',
        items: [{ qty: 1, unitPrice: '12.30' }],
        payments: [{ method: 'BANK', amount: '12.30' }],
    };
    pool.query.mockResolvedValueOnce({ rows: [order] });
    await get('/' + order.orderId, 'MANAGER').expect(200, order);
    expect(pool.query).toHaveBeenCalledWith(expect.any(String), [null, order.orderId]);
});
