jest.mock('../src/config/db', () => ({ connect: jest.fn(), query: jest.fn() }));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const pool = require('../src/config/db');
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
    const unit = { id: 8, unit_name: 'bottle', conversion_rate: 1, barcode: null, price: '10000.00' };
    const created = { id: 3, sku: product.sku, name: product.name, base_unit: product.base_unit, available_base_qty: 0 };
    const client = {
        query: jest.fn().mockResolvedValueOnce({})
            .mockResolvedValueOnce({ rows: [created] })
            .mockResolvedValueOnce({ rows: [unit] })
            .mockResolvedValueOnce({}),
        release: jest.fn(),
    };
    pool.connect.mockResolvedValue(client);

    const response = await request(app).post('/api/products')
        .set('Authorization', authorization('MANAGER')).send(product).expect(201);
    expect(response.body).toEqual({ ...created, units: [unit] });
    expect(client.query).toHaveBeenLastCalledWith('COMMIT');
});

test('a duplicate barcode rolls back the newly created product', async () => {
    const duplicate = Object.assign(new Error('duplicate'), { code: '23505', constraint: 'product_units_barcode_key' });
    const client = {
        query: jest.fn().mockResolvedValueOnce({})
            .mockResolvedValueOnce({ rows: [{ id: 3 }] })
            .mockRejectedValueOnce(duplicate)
            .mockResolvedValueOnce({}),
        release: jest.fn(),
    };
    pool.connect.mockResolvedValue(client);

    await request(app).post('/api/products')
        .set('Authorization', authorization('MANAGER')).send(product).expect(409);
    expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
});

test('a cashier cannot create a product', async () => {
    await request(app).post('/api/products')
        .set('Authorization', authorization('CASHIER')).send(product).expect(403);
    expect(pool.connect).not.toHaveBeenCalled();
});

test('a manager can clear a unit barcode and set its price to zero', async () => {
    const unit = { id: 8, unit_name: 'bottle', conversion_rate: 1, barcode: null, price: '0.00' };
    pool.query.mockResolvedValueOnce({ rows: [unit] });
    const response = await request(app).patch('/api/products/3/units/8')
        .set('Authorization', authorization('MANAGER')).send({ barcode: null, price: 0 }).expect(200);

    expect(response.body).toEqual(unit);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('WHERE product_id=$1 AND id=$2'),
        [3, 8, undefined, true, null, '0.00']);
});

test('a manager can stop selling a product without deleting it', async () => {
    pool.query.mockResolvedValueOnce({ rows: [{ id: 3, is_active: false }] });
    await request(app).patch('/api/products/3')
        .set('Authorization', authorization('MANAGER')).send({ is_active: false }).expect(200);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('UPDATE products'),
        [3, undefined, undefined, false]);
});

test('a cashier can look up an active selling unit by barcode', async () => {
    const match = { id: 3, available_base_qty: 12, unit: { id: 8, barcode: '000123' } };
    pool.query.mockResolvedValueOnce({ rows: [match] });
    const response = await request(app).get('/api/products/barcode/000123')
        .set('Authorization', authorization('CASHIER')).expect(200);
    expect(response.body).toEqual(match);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('p.is_active=TRUE'), ['000123']);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('AS available_base_qty'), ['000123']);
});

test('the catalog returns available stock for products, including those out of stock', async () => {
    const rows = [
        { id: 3, available_base_qty: 12, units: [{ id: 8, conversion_rate: 1 }, { id: 9, conversion_rate: 6 }] },
        { id: 4, available_base_qty: 0, units: [{ id: 10, conversion_rate: 1 }] },
    ];
    pool.query.mockResolvedValueOnce({ rows });

    await request(app).get('/api/products').set('Authorization', authorization('CASHIER')).expect(200, rows);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('COALESCE(SUM(remaining_qty), 0)'), [true]);
});

test.each([['CASHIER', true], ['ADMIN', false], ['MANAGER', false]])('%s can list products with is_active=%s', async (role, active) => {
    const rows = [{ id: 3, units: [] }];
    pool.query.mockResolvedValueOnce({ rows });
    await request(app).get('/api/products').query({ is_active: active })
        .set('Authorization', authorization(role)).expect(200, rows);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('WHERE p.is_active = $1'), [active]);
});

test('a cashier cannot list inactive products', async () => {
    await request(app).get('/api/products?is_active=false')
        .set('Authorization', authorization('CASHIER')).expect(403);
    expect(pool.query).not.toHaveBeenCalled();
});

test.each(['all', '', 'true&is_active=false'])('rejects invalid is_active=%s', async (value) => {
    await request(app).get('/api/products?is_active=' + value)
        .set('Authorization', authorization('MANAGER')).expect(400);
    expect(pool.query).not.toHaveBeenCalled();
});

test('the current shift lookup uses the ID of the signed-in cashier', async () => {
    const shift = { shiftId: 7, openingCash: '2000.00', expectedCash: '2000.00', openedAt: '2026-12-08T02:00:00.000Z' };
    pool.query.mockResolvedValueOnce({ rows: [shift] }).mockResolvedValueOnce({ rows: [] });

    const path = '/api/shifts/current?cashierId=99';
    const authorizationHeader = authorization('CASHIER');
    const response = await request(app).get(path).set('Authorization', authorizationHeader).expect(200);
    expect(response.body).toEqual({ ...shift, openingCash: 2000, expectedCash: 2000 });
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining("status='OPEN'"), [14]);

    const empty = await request(app).get(path).set('Authorization', authorizationHeader).expect(200);
    expect(empty.body).toBeNull();
});

test.each([
    ['cash', '55000.00', 155000],
    ['bank transfer', '0', 100000],
    ['split cash and bank transfer', '20000.00', 120000],
])('current shift and close shift agree for a %s sale', async (_method, cashRevenue, expectedCash) => {
    const openedAt = '2026-12-08T02:00:00.000Z';
    pool.query.mockResolvedValueOnce({
        rows: [{ shiftId: 7, openingCash: '100000.00', expectedCash: expectedCash.toFixed(2), openedAt }],
    });
    const client = {
        query: jest.fn().mockResolvedValueOnce({})
            .mockResolvedValueOnce({ rowCount: 1, rows: [{ opening_cash: '100000.00' }] })
            .mockResolvedValueOnce({ rows: [{ cash_revenue: cashRevenue }] })
            .mockResolvedValue({}),
        release: jest.fn(),
    };
    pool.connect.mockResolvedValueOnce(client);
    const token = authorization('CASHIER');

    await request(app).get('/api/shifts/current').set('Authorization', token)
        .expect(200, { shiftId: 7, openingCash: 100000, expectedCash, openedAt });
    await request(app).post('/api/shifts/close').set('Authorization', token)
        .send({ shiftId: 7, actualCash: expectedCash })
        .expect(200, { expected: expectedCash, actual: expectedCash, variance: 0 });

    const [closeCashQuery] = client.query.mock.calls[2];
    expect(closeCashQuery).toContain("WHERE o.shift_id=$1 AND p.method='CASH'");
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining(closeCashQuery.replace('$1', 's.id')), [14]);
});

test('cashier history defaults to all statuses and only their own shifts', async () => {
    const open = {
        shiftId: 7, cashierId: 14, cashierUsername: 'cashier', status: 'OPEN', openingCash: '100000.00',
        expected: null, actual: null, variance: null, note: null, openedAt: '2026-12-08T02:00:00.000Z', closedAt: null,
    };
    pool.query.mockResolvedValueOnce({ rows: [open] });

    await request(app).get('/api/shifts/history').set('Authorization', authorization('CASHIER'))
        .expect(200, { rows: [open], page: 1, pageSize: 20, hasMore: false });
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('s.cashier_id=$1'), [14, null, 21, 0]);
});

test('a manager can filter history by cashier and status and request the next page', async () => {
    const rows = [{ shiftId: 7, status: 'PENDING_APPROVAL' }, { shiftId: 6, status: 'PENDING_APPROVAL' }];
    pool.query.mockResolvedValueOnce({ rows }).mockResolvedValueOnce({ rows: [] });
    const manager = authorization('MANAGER');

    await request(app).get('/api/shifts/history?cashierId=3&status=PENDING_APPROVAL&page=2&pageSize=1')
        .set('Authorization', manager).expect(200, { rows: [rows[0]], page: 2, pageSize: 1, hasMore: true });
    expect(pool.query).toHaveBeenNthCalledWith(1, expect.stringContaining('s.status=$2'), [3, 'PENDING_APPROVAL', 2, 1]);

    await request(app).get('/api/shifts/history?status=CLOSED').set('Authorization', manager)
        .expect(200, { rows: [], page: 1, pageSize: 20, hasMore: false });
    expect(pool.query).toHaveBeenNthCalledWith(2, expect.any(String), [null, 'CLOSED', 21, 0]);
});

test('shift history prevents access outside the authorized role and cashier scope', async () => {
    await request(app).get('/api/shifts/history').expect(401);
    await request(app).get('/api/shifts/history').set('Authorization', authorization('ADMIN')).expect(403);
    await request(app).get('/api/shifts/history?cashierId=3')
        .set('Authorization', authorization('CASHIER')).expect(403);
    const tokenWithoutId = jwt.sign({ role: 'CASHIER', tokenUse: 'access' }, secret);
    await request(app).get('/api/shifts/history').set('Authorization', 'Bearer ' + tokenWithoutId).expect(401);
    expect(pool.query).not.toHaveBeenCalled();
});

test.each(['status=UNKNOWN', 'page=0', 'pageSize=101', 'cashierId=0'])('shift history rejects %s', async query => {
    await request(app).get(`/api/shifts/history?${query}`).set('Authorization', authorization('MANAGER')).expect(400);
    expect(pool.query).not.toHaveBeenCalled();
});

test('a manager can review cash discrepancies and approve a pending shift', async () => {
    const pending = {
        shiftId: 7, cashierId: 3, cashierUsername: 'cashier', expected: '120000.00',
        actual: '110000.00', variance: '-10000.00', note: 'Cash short at closing',
        closedAt: '2026-12-08T10:00:00.000Z',
    };
    const closed = { shiftId: 7, status: 'CLOSED' };
    pool.query.mockResolvedValueOnce({ rows: [pending] }).mockResolvedValueOnce({ rows: [closed] });
    const manager = authorization('MANAGER');

    const list = await request(app).get('/api/shifts/pending').set('Authorization', manager).expect(200);
    expect(list.body).toEqual([pending]);
    expect(pool.query).toHaveBeenNthCalledWith(1, expect.stringContaining("WHERE s.status='PENDING_APPROVAL'"));

    const approval = await request(app).post('/api/shifts/approve')
        .set('Authorization', manager).send({ shiftId: 7 }).expect(200);
    expect(approval.body).toEqual(closed);
    expect(pool.query).toHaveBeenNthCalledWith(2,
        expect.stringMatching(/SET status='CLOSED'\s+WHERE id=\$1 AND status='PENDING_APPROVAL'/), [7]);
});

test.each(['CASHIER', 'ADMIN'])('%s cannot view or approve pending shifts', async role => {
    const token = authorization(role);
    await request(app).get('/api/shifts/pending').set('Authorization', token).expect(403);
    await request(app).post('/api/shifts/approve').set('Authorization', token).send({ shiftId: 7 }).expect(403);
    expect(pool.query).not.toHaveBeenCalled();
});

test('shift approval requires authentication and a valid shift ID', async () => {
    await request(app).post('/api/shifts/approve').send({ shiftId: 7 }).expect(401);
    await request(app).post('/api/shifts/approve')
        .set('Authorization', authorization('MANAGER')).send({ shiftId: 0 }).expect(400);
    expect(pool.query).not.toHaveBeenCalled();
});

test.each([[0, 404], [1, 409]])('approval handles a failed transition when the shift lookup returns %i rows',
    async (rowCount, expectedStatus) => {
        pool.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rowCount });
        await request(app).post('/api/shifts/approve')
            .set('Authorization', authorization('MANAGER')).send({ shiftId: 7 }).expect(expectedStatus);
    });
