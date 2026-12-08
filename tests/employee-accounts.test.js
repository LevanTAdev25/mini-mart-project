jest.mock('../src/config/db', () => ({ query: jest.fn() }));

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../src/app');
const pool = require('../src/config/db');

const accessSecret = 'test-employee-access-secret';
const bearer = (role) => 'Bearer ' + jwt.sign({ id: 1, role }, accessSecret);
const credentials = { username: 'cashier_01', password: 'example-password' };

beforeAll(() => {
    jest.replaceProperty(process, 'env', {
        ...process.env,
        JWT_SECRET: accessSecret,
        JWT_REFRESH_SECRET: 'test-employee-refresh-secret',
        JWT_EXPIRES: '15m',
        JWT_REFRESH_EXPIRES: '7d',
    });
});

beforeEach(() => pool.query.mockReset());
afterAll(() => jest.restoreAllMocks());

test('an admin can provision a cashier who can sign in with the supplied password', async () => {
    const employee = { id: 2, username: credentials.username, fullName: null, role: 'CASHIER' };
    pool.query.mockResolvedValueOnce({ rows: [employee] });

    const created = await request(app).post('/api/users')
        .set('Authorization', bearer('ADMIN'))
        .send({ ...credentials, username: ' cashier_01 ' })
        .expect(201);

    expect(created.body).toEqual(employee);
    const [sql, [username, hash, fullName, role]] = pool.query.mock.calls[0];
    expect(sql).toContain('ON CONFLICT (username) DO NOTHING');
    expect([username, fullName, role]).toEqual(['cashier_01', null, 'CASHIER']);
    expect(hash).not.toBe(credentials.password);
    expect(await bcrypt.compare(credentials.password, hash)).toBe(true);

    pool.query.mockResolvedValueOnce({ rows: [{ ...employee, password_hash: hash }] });
    const login = await request(app).post('/api/auth/login').send(credentials).expect(200);
    expect(login.body.user).toEqual({ id: 2, role: 'CASHIER' });
});

test('an admin can provision a manager with a full name', async () => {
    const employee = { id: 3, username: 'manager_02', fullName: 'Nguyen Van An', role: 'MANAGER' };
    pool.query.mockResolvedValueOnce({ rows: [employee] });

    const response = await request(app).post('/api/users')
        .set('Authorization', bearer('ADMIN'))
        .send({ username: employee.username, password: credentials.password, fullName: ' Nguyen Van An ', role: 'MANAGER' })
        .expect(201);

    expect(response.body).toEqual(employee);
    expect(pool.query.mock.calls[0][1].slice(2)).toEqual(['Nguyen Van An', 'MANAGER']);
});

test.each(['MANAGER', 'CASHIER'])('%s cannot provision accounts', async (role) => {
    await request(app).post('/api/users').set('Authorization', bearer(role)).send(credentials).expect(403);
    expect(pool.query).not.toHaveBeenCalled();
});

test('an unauthenticated request cannot provision accounts', async () => {
    await request(app).post('/api/users').send(credentials).expect(401);
    expect(pool.query).not.toHaveBeenCalled();
});

test.each([
    { role: 'ADMIN' },
    { password: 'short' },
    { password: 'é'.repeat(37) },
    { username: '  ' },
])('rejects invalid employee data %j', async (fields) => {
    await request(app).post('/api/users').set('Authorization', bearer('ADMIN'))
        .send({ ...credentials, ...fields }).expect(400);
    expect(pool.query).not.toHaveBeenCalled();
});

test('an existing username returns a conflict', async () => {
    pool.query.mockResolvedValueOnce({ rows: [] });
    await request(app).post('/api/users')
        .set('Authorization', bearer('ADMIN')).send(credentials).expect(409);
});
