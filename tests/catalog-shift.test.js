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
    const created = { id: 3, sku: product.sku, name: product.name, base_unit: product.base_unit };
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
    const match = { id: 3, unit: { id: 8, barcode: '000123' } };
    pool.query.mockResolvedValueOnce({ rows: [match] });
    const response = await request(app).get('/api/products/barcode/000123')
        .set('Authorization', authorization('CASHIER')).expect(200);
    expect(response.body).toEqual(match);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('p.is_active=TRUE'), ['000123']);
});

test('the current shift lookup uses the ID of the signed-in cashier', async () => {
    const shift = { shiftId: 7, openingCash: '2000.00', openedAt: '2026-12-08T02:00:00.000Z' };
    pool.query.mockResolvedValueOnce({ rows: [shift] }).mockResolvedValueOnce({ rows: [] });

    const path = '/api/shifts/current?cashierId=99';
    const authorizationHeader = authorization('CASHIER');
    const response = await request(app).get(path).set('Authorization', authorizationHeader).expect(200);
    expect(response.body).toEqual({ ...shift, openingCash: 2000 });
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining("status='OPEN'"), [14]);

    const empty = await request(app).get(path).set('Authorization', authorizationHeader).expect(200);
    expect(empty.body).toBeNull();
});
