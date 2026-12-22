const mockPrisma = {
    user: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    refreshToken: { findUnique: jest.fn(), deleteMany: jest.fn(), create: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn((fn) => fn(mockPrisma)),
};
jest.mock('../src/config/prisma', () => mockPrisma);

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const prisma = require('../src/config/prisma');
const { setCacheClient } = require('../src/config/cache');
const app = require('../src/app');
const { cleanupExpiredTokens } = require('../src/modules/auth/auth.service');

const accessSecret = 'test-access-key';
const refreshSecret = 'test-refresh-key';
const previousAccess = process.env.JWT_SECRET;
const previousRefresh = process.env.JWT_REFRESH_SECRET;
const authorization = (role, id = 14) => 'Bearer ' + jwt.sign({ id, role, tokenUse: 'access' }, accessSecret);
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation((fn) => fn(prisma));
    process.env.JWT_SECRET = accessSecret;
    process.env.JWT_REFRESH_SECRET = refreshSecret;
});

afterAll(() => {
    if (previousAccess === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousAccess;
    if (previousRefresh === undefined) delete process.env.JWT_REFRESH_SECRET;
    else process.env.JWT_REFRESH_SECRET = previousRefresh;
});

test('login stores a SHA-256 hash of a random refresh token expiring in 7 days', async () => {
    const before = Date.now();
    prisma.user.findFirst.mockResolvedValueOnce({
        id: 14, username: 'staff', fullName: 'Staff A', passwordHash: bcrypt.hashSync('secret123', 4), role: { name: 'CASHIER' },
    });
    prisma.refreshToken.create.mockResolvedValueOnce({});

    const response = await request(app)
        .post('/api/auth/login')
        .send({ username: 'staff', password: 'secret123' })
        .expect(200);

    expect(response.body.user).toEqual({ id: 14, username: 'staff', fullName: 'Staff A', role: 'CASHIER' });
    const claims = jwt.verify(response.body.accessToken, accessSecret);
    expect(claims.sub).toBe('14');
    expect(typeof claims.iat_ms).toBe('number');
    const rawToken = response.body.refreshToken;
    expect(typeof rawToken).toBe('string');
    expect(rawToken.length).toBeGreaterThanOrEqual(40);
    expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
    const created = prisma.refreshToken.create.mock.calls[0][0].data;
    expect(created.userId).toBe(14);
    expect(created.tokenHash).toBe(sha256(rawToken));
    expect(created.tokenHash).not.toBe(rawToken);
    expect(created.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 7 * 24 * 60 * 60 * 1000 - 1000);
});

test('refresh rotates a valid opaque token and issues the current account role', async () => {
    const oldToken = 'old-opaque-refresh-token';
    prisma.refreshToken.findUnique.mockResolvedValueOnce({ id: 99, userId: 14 });
    prisma.refreshToken.deleteMany.mockResolvedValueOnce({ count: 1 });
    prisma.user.findFirst.mockResolvedValueOnce({ id: 14, username: 'staff', role: { name: 'CASHIER' } });
    prisma.refreshToken.create.mockResolvedValueOnce({});

    const response = await request(app)
        .post('/api/auth/refresh')
        .send({ refreshToken: oldToken })
        .expect(200);

    expect(jwt.verify(response.body.accessToken, accessSecret))
        .toMatchObject({ id: 14, role: 'CASHIER', username: 'staff', tokenUse: 'access' });
    expect(response.body.refreshToken).toBeTruthy();
    expect(response.body.refreshToken).not.toBe(oldToken);
    expect(prisma.refreshToken.findUnique).toHaveBeenCalledWith({
        where: { tokenHash: sha256(oldToken) },
        select: { id: true, userId: true },
    });
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { id: 99, expiresAt: { gt: expect.any(Date) } },
    });
    expect(prisma.refreshToken.create.mock.calls[0][0].data.tokenHash)
        .toBe(sha256(response.body.refreshToken));
});

test('refresh rejects unknown, expired/raced, and disabled-account tokens', async () => {
    prisma.refreshToken.findUnique.mockResolvedValueOnce(null);
    await request(app).post('/api/auth/refresh').send({ refreshToken: 'unknown' }).expect(401);

    prisma.refreshToken.findUnique.mockResolvedValueOnce({ id: 1, userId: 14 });
    prisma.refreshToken.deleteMany.mockResolvedValueOnce({ count: 0 });
    await request(app).post('/api/auth/refresh').send({ refreshToken: 'expired-or-raced' }).expect(401);

    prisma.refreshToken.findUnique.mockResolvedValueOnce({ id: 2, userId: 14 });
    prisma.refreshToken.deleteMany.mockResolvedValueOnce({ count: 1 });
    prisma.user.findFirst.mockResolvedValueOnce(null);
    await request(app).post('/api/auth/refresh').send({ refreshToken: 'disabled-user' }).expect(401);
});

test('legacy JWT refresh tokens are rejected and cannot be used as bearer tokens', async () => {
    process.env.JWT_REFRESH_SECRET = accessSecret;
    const access = jwt.sign({ id: 14, tokenUse: 'access' }, accessSecret, { expiresIn: '1h' });
    const refresh = jwt.sign({ id: 14, role: 'ADMIN', tokenUse: 'refresh' }, accessSecret, { expiresIn: '1h' });
    prisma.refreshToken.findUnique.mockResolvedValueOnce(null);
    await request(app).post('/api/auth/refresh').send({ refreshToken: access }).expect(401);
    await request(app).get('/api/products').set('Authorization', 'Bearer ' + refresh).expect(401);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
});

test('logout deletes the hashed token idempotently and validates input', async () => {
    await request(app).post('/api/auth/logout').send({}).expect(400);
    prisma.refreshToken.deleteMany.mockResolvedValueOnce({ count: 0 });
    await request(app).post('/api/auth/logout').send({ refreshToken: 'my-token' }).expect(204);
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { tokenHash: sha256('my-token') },
    });
});

test('logout-all requires bearer auth and deletes all tokens for the current user', async () => {
    await request(app).post('/api/auth/logout-all').expect(401);
    prisma.refreshToken.deleteMany.mockResolvedValueOnce({ count: 3 });
    await request(app).post('/api/auth/logout-all').set('Authorization', authorization('CASHIER', 14)).expect(204);
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 14 } });
});

test('cleanupExpiredTokens deletes tokens with expiresAt <= now', async () => {
    prisma.refreshToken.deleteMany.mockResolvedValueOnce({ count: 5 });
    const count = await cleanupExpiredTokens();
    expect(count).toBe(5);
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { expiresAt: { lte: expect.any(Date) } },
    });
});

test('sales reports require admin or manager access and valid date or shift filters', async () => {
    const path = '/api/reports/sales';
    await request(app).get(path + '?shiftId=7').set('Authorization', authorization('CASHIER')).expect(403);
    await request(app).get(path + '?from=2026-12-31&to=2026-12-01')
        .set('Authorization', authorization('ADMIN')).expect(400);
    await request(app).get(path + '?from=2026-12-01&shiftId=7')
        .set('Authorization', authorization('ADMIN')).expect(400);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();

    prisma.$queryRaw.mockResolvedValueOnce([]);
    await request(app).get(path + '?shiftId=7').set('Authorization', authorization('MANAGER')).expect(200);
});

test('healthcheck, /auth/me, and /auth/change-password with revoked_before work as expected', async () => {
    const store = new Map();
    const fakeRedis = {
        get: jest.fn(async (k) => (store.has(k) ? store.get(k) : null)),
        set: jest.fn(async (k, v) => { store.set(k, v); }),
        incr: jest.fn(async () => 1),
    };
    setCacheClient(fakeRedis);
    try {
        prisma.$queryRaw.mockResolvedValueOnce([{ '?column?': 1 }]);
        await request(app).get('/health').expect(200, { status: 'ok' });
        prisma.$queryRaw.mockRejectedValueOnce(new Error('db down'));
        await request(app).get('/health').expect(503, { status: 'error' });

        const profile = { id: 14, username: 'staff', fullName: 'Staff A', role: 'CASHIER', isActive: true, createdAt: '2026-12-01T00:00:00.000Z' };
        prisma.user.findFirst.mockResolvedValueOnce({ ...profile, role: { name: 'CASHIER' } });
        await request(app).get('/api/auth/me').set('Authorization', authorization('CASHIER')).expect(200, profile);

        const hash = bcrypt.hashSync('old-password', 4);
        prisma.user.findFirst.mockResolvedValueOnce({ id: 14, username: 'staff', passwordHash: hash, role: { name: 'CASHIER' } });
        await request(app).post('/api/auth/change-password').set('Authorization', authorization('CASHIER'))
            .send({ currentPassword: 'wrong-password', newPassword: 'new-strong-password' }).expect(401);

        const oldToken = 'Bearer ' + jwt.sign({ sub: '14', id: 14, role: 'CASHIER', username: 'staff', tokenUse: 'access', iat_ms: Date.now() - 5000 }, accessSecret);
        prisma.user.findFirst.mockResolvedValueOnce({ id: 14, username: 'staff', passwordHash: hash, role: { name: 'CASHIER' } });
        prisma.user.update.mockResolvedValueOnce({});
        prisma.refreshToken.deleteMany.mockResolvedValueOnce({ count: 2 });
        prisma.refreshToken.create.mockResolvedValueOnce({});
        const changed = await request(app).post('/api/auth/change-password').set('Authorization', oldToken)
            .send({ currentPassword: 'old-password', newPassword: 'new-strong-password' }).expect(200);
        expect(changed.body.accessToken).toBeTruthy();
        expect(changed.body.refreshToken).toBeTruthy();
        expect(fakeRedis.set).toHaveBeenCalledWith('user:14:revoked_before', expect.any(String), 'EX', 900);

        // Old token is rejected immediately
        await request(app).get('/api/auth/me').set('Authorization', oldToken).expect(401);

        // Newly issued token from change-password keeps working immediately
        prisma.user.findFirst.mockResolvedValueOnce({ ...profile, role: { name: 'CASHIER' } });
        await request(app).get('/api/auth/me').set('Authorization', 'Bearer ' + changed.body.accessToken).expect(200, profile);
    } finally {
        setCacheClient(null);
    }
});

test('auth distinguishes Redis cache miss from Redis error with PostgreSQL fallback', async () => {
    const profile = { id: 14, username: 'staff', fullName: 'Staff A', role: 'CASHIER', isActive: true, createdAt: '2026-12-01T00:00:00.000Z' };
    const token = authorization('CASHIER', 14);
    const fakeRedis = { get: jest.fn() };
    setCacheClient(fakeRedis);
    try {
        // Redis alive, no revoked_before key -> passes without calling prisma.user.findUnique
        fakeRedis.get.mockResolvedValueOnce(null);
        prisma.user.findFirst.mockResolvedValueOnce({ ...profile, role: { name: 'CASHIER' } });
        await request(app).get('/api/auth/me').set('Authorization', token).expect(200, profile);
        expect(prisma.user.findUnique).not.toHaveBeenCalled();

        // Redis throws error + DB user active & role matches -> 200
        fakeRedis.get.mockRejectedValueOnce(new Error('Redis connection timeout'));
        prisma.user.findUnique.mockResolvedValueOnce({ isActive: true, role: { name: 'CASHIER' } });
        prisma.user.findFirst.mockResolvedValueOnce({ ...profile, role: { name: 'CASHIER' } });
        await request(app).get('/api/auth/me').set('Authorization', token).expect(200, profile);
        expect(prisma.user.findUnique).toHaveBeenCalledWith({
            where: { id: 14 },
            select: { isActive: true, role: { select: { name: true } } },
        });

        // Redis throws error + DB user inactive -> 401
        fakeRedis.get.mockRejectedValueOnce(new Error('ECONNREFUSED'));
        prisma.user.findUnique.mockResolvedValueOnce({ isActive: false, role: { name: 'CASHIER' } });
        await request(app).get('/api/auth/me').set('Authorization', token).expect(401);

        // Redis throws error + DB role changed -> 401
        fakeRedis.get.mockRejectedValueOnce(new Error('ECONNREFUSED'));
        prisma.user.findUnique.mockResolvedValueOnce({ isActive: true, role: { name: 'MANAGER' } });
        await request(app).get('/api/auth/me').set('Authorization', token).expect(401);
    } finally {
        setCacheClient(null);
    }
});

test('sales Excel export, top-products, and inventory-valuation reports return valid responses', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([
        {
            bucket: '2026-12-01', orderCount: 2, revenue: '30000.00', cogs: '20000.00', grossProfit: '10000.00',
            ordersWithoutCost: 0, refundedCount: 0, refundedTotal: '0.00', inventoryLoss: '1000.00', netProfitEstimate: '9000.00',
        },
    ]);
    const exp = await request(app).get('/api/reports/sales/export?from=2026-12-01&to=2026-12-31')
        .set('Authorization', authorization('MANAGER')).expect(200);
    expect(exp.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(exp.headers['content-disposition']).toContain('sales-report.xlsx');

    prisma.$queryRaw.mockResolvedValueOnce([
        { productId: 1, sku: 'W1', name: 'Water', totalBaseQty: 5, grossRevenue: '55000.00', netRevenue: '50000.00', revenue: '50000.00' },
    ]);
    const top = await request(app).get('/api/reports/top-products?from=2026-12-01&to=2026-12-31&limit=5&sortBy=qty')
        .set('Authorization', authorization('MANAGER')).expect(200);
    expect(top.body).toEqual({
        sortBy: 'qty',
        limit: 5,
        rows: [{ productId: 1, sku: 'W1', name: 'Water', totalBaseQty: 5, grossRevenue: '55000.00', netRevenue: '50000.00', revenue: '50000.00' }],
    });

    prisma.$queryRaw.mockResolvedValueOnce([
        { productId: 1, sku: 'W1', name: 'Water', baseUnit: 'bottle', totalBaseQty: 10, totalValue: '80000.50' },
        { productId: 2, sku: 'M1', name: 'Milk', baseUnit: 'box', totalBaseQty: 2, totalValue: '20000.25' },
    ]);
    const val = await request(app).get('/api/reports/inventory-valuation?includeInactive=false')
        .set('Authorization', authorization('ADMIN')).expect(200);
    expect(val.body.grandTotalValue).toBe('100000.75');
    expect(val.body.items).toHaveLength(2);
    const [valSql, valParam] = prisma.$queryRaw.mock.calls[prisma.$queryRaw.mock.calls.length - 1];
    expect(valSql.join('?')).toContain('p.is_active = true');
    expect(valParam).toBe(false);
});

test('sales report returns exact decimal strings and exposes missing historical cost', async () => {
    const rows = [
        { bucket: '7', orderCount: 2, revenue: '10.30', cogs: '6.20', grossProfit: '4.10', ordersWithoutCost: 0 },
        { bucket: '8', orderCount: 1, revenue: '20.30', cogs: null, grossProfit: null, ordersWithoutCost: 1 },
    ];
    prisma.$queryRaw.mockResolvedValueOnce(rows);
    const response = await request(app).get('/api/reports/sales?from=2026-12-01&to=2026-12-31&groupBy=shift')
        .set('Authorization', authorization('ADMIN')).expect(200);
    expect(response.body).toEqual({ groupBy: 'shift', rows });
    const [strings, ...params] = prisma.$queryRaw.mock.calls[0];
    expect(strings.join('?')).toContain('m.unit_cost');
    expect(strings.join('?')).toContain('shift_id::text AS bucket');
    expect(params).toContain('2026-12-01');
    expect(params).toContain('2026-12-31');
});

test('undeclared HTTP methods on declared routes return 405 with Allow header, unknown paths return 404', async () => {
    const me = await request(app).trace('/api/auth/me').expect(405);
    expect(me.headers.allow).toContain('GET');
    const health = await request(app).trace('/health').expect(405);
    expect(health.headers.allow).toContain('GET');
    await request(app).get('/api/unknown-route').expect(404);
});
