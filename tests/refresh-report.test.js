jest.mock('../src/config/db', () => ({ query: jest.fn() }));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const pool = require('../src/config/db');
const app = require('../src/app');

const accessSecret = 'test-access-key';
const refreshSecret = 'test-refresh-key';
const previousAccess = process.env.JWT_SECRET;
const previousRefresh = process.env.JWT_REFRESH_SECRET;
const authorization = (role) => 'Bearer ' + jwt.sign({ id: 14, role }, accessSecret);

beforeEach(() => {
    jest.resetAllMocks();
    process.env.JWT_SECRET = accessSecret;
    process.env.JWT_REFRESH_SECRET = refreshSecret;
});

afterAll(() => {
    if (previousAccess === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousAccess;
    if (previousRefresh === undefined) delete process.env.JWT_REFRESH_SECRET;
    else process.env.JWT_REFRESH_SECRET = previousRefresh;
});

test('refresh accepts an existing refresh token and issues the current account role', async () => {
    const token = jwt.sign({ id: 14, role: 'ADMIN' }, refreshSecret, { expiresIn: '1h' });
    pool.query.mockResolvedValueOnce({ rows: [{ id: 14, username: 'staff', role: 'CASHIER' }] });
    const response = await request(app).post('/api/auth/refresh').send({ refreshToken: token }).expect(200);
    expect(jwt.verify(response.body.accessToken, accessSecret))
        .toMatchObject({ id: 14, role: 'CASHIER', username: 'staff', tokenUse: 'access' });
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('is_active=TRUE'), [14]);
});

test('refresh rejects a disabled account and expired tokens', async () => {
    const claims = { id: 14, tokenUse: 'refresh' };
    pool.query.mockResolvedValueOnce({ rows: [] });
    await request(app).post('/api/auth/refresh')
        .send({ refreshToken: jwt.sign(claims, refreshSecret, { expiresIn: '1h' }) }).expect(401);
    await request(app).post('/api/auth/refresh')
        .send({ refreshToken: jwt.sign(claims, refreshSecret, { expiresIn: -1 }) }).expect(401);
    expect(pool.query).toHaveBeenCalledTimes(1);
});

test('the two token types cannot be interchanged even with the same signing secret', async () => {
    process.env.JWT_REFRESH_SECRET = accessSecret;
    const access = jwt.sign({ id: 14, tokenUse: 'access' }, accessSecret, { expiresIn: '1h' });
    const refresh = jwt.sign({ id: 14, role: 'ADMIN', tokenUse: 'refresh' }, accessSecret, { expiresIn: '1h' });
    await request(app).post('/api/auth/refresh').send({ refreshToken: access }).expect(401);
    await request(app).get('/api/products').set('Authorization', 'Bearer ' + refresh).expect(401);
    expect(pool.query).not.toHaveBeenCalled();
});

test('sales reports require admin access and valid date or shift filters', async () => {
    const path = '/api/reports/sales';
    await request(app).get(path + '?shiftId=7').set('Authorization', authorization('MANAGER')).expect(403);
    await request(app).get(path + '?from=2026-12-31&to=2026-12-01')
        .set('Authorization', authorization('ADMIN')).expect(400);
    await request(app).get(path + '?from=2026-12-01&shiftId=7')
        .set('Authorization', authorization('ADMIN')).expect(400);
    expect(pool.query).not.toHaveBeenCalled();
});

test('sales report returns exact decimal strings and exposes missing historical cost', async () => {
    const rows = [
        { bucket: '7', orderCount: 2, revenue: '10.30', cogs: '6.20', grossProfit: '4.10', ordersWithoutCost: 0 },
        { bucket: '8', orderCount: 1, revenue: '20.30', cogs: null, grossProfit: null, ordersWithoutCost: 1 },
    ];
    pool.query.mockResolvedValueOnce({ rows });
    const response = await request(app).get('/api/reports/sales?from=2026-12-01&to=2026-12-31&groupBy=shift')
        .set('Authorization', authorization('ADMIN')).expect(200);
    expect(response.body).toEqual({ groupBy: 'shift', rows });
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('m.unit_cost'),
        ['2026-12-01', '2026-12-31', undefined, 'shift']);
});
