const mockPrisma = {
    user: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
    },
    refreshToken: { create: jest.fn(), deleteMany: jest.fn() },
    $transaction: jest.fn((fn) => fn(mockPrisma)),
};
jest.mock('../src/config/prisma', () => mockPrisma);

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../src/app');
const prisma = require('../src/config/prisma');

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

beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation((fn) => fn(prisma));
});
afterAll(() => jest.restoreAllMocks());

test('login returns a Vietnamese message when the JSON has a trailing comma', async () => {
    await request(app).post('/api/auth/login')
        .type('json')
        .send('{"username":"cashier_01","password":"example-password",}')
        .expect(400, { message: 'Dữ liệu JSON không hợp lệ. Hãy kiểm tra dấu ngoặc, dấu phẩy và dấu ngoặc kép.' });
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
});

test('an unexpected login error returns a generic Vietnamese message', async () => {
    const error = new Error('Database connection failed');
    prisma.user.findFirst.mockRejectedValueOnce(error);
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
        await request(app).post('/api/auth/login').send(credentials)
            .expect(500, { message: 'Đã xảy ra lỗi máy chủ. Vui lòng thử lại sau.' });
        expect(log).toHaveBeenCalledWith(error);
    } finally {
        log.mockRestore();
    }
});

test('an unknown API route returns a Vietnamese JSON response', async () => {
    await request(app).get('/api/unknown-route')
        .expect(404, { message: 'Không tìm thấy đường dẫn API.' });
});

test('an admin can provision a cashier who can sign in with the supplied password', async () => {
    const employeeRecord = { id: 2, username: credentials.username, fullName: null, role: { name: 'CASHIER' } };
    const employee = { id: 2, username: credentials.username, fullName: null, role: 'CASHIER' };
    prisma.user.create.mockResolvedValueOnce(employeeRecord);

    const created = await request(app).post('/api/users')
        .set('Authorization', bearer('ADMIN'))
        .send({ ...credentials, username: ' cashier_01 ' })
        .expect(201);

    expect(created.body).toEqual(employee);
    const { data } = prisma.user.create.mock.calls[0][0];
    expect([data.username, data.fullName, data.role]).toEqual(['cashier_01', null, { connect: { name: 'CASHIER' } }]);
    expect(data.passwordHash).not.toBe(credentials.password);
    expect(await bcrypt.compare(credentials.password, data.passwordHash)).toBe(true);

    prisma.user.findFirst.mockResolvedValueOnce({ ...employeeRecord, passwordHash: data.passwordHash });
    prisma.refreshToken.create.mockResolvedValueOnce({});
    const login = await request(app).post('/api/auth/login').send(credentials).expect(200);
    expect(login.body.user).toEqual({ id: 2, username: 'cashier_01', fullName: null, role: 'CASHIER' });
});

test('an admin can provision a manager with a full name', async () => {
    const employeeRecord = { id: 3, username: 'manager_02', fullName: 'Nguyen Van An', role: { name: 'MANAGER' } };
    const employee = { id: 3, username: 'manager_02', fullName: 'Nguyen Van An', role: 'MANAGER' };
    prisma.user.create.mockResolvedValueOnce(employeeRecord);

    const response = await request(app).post('/api/users')
        .set('Authorization', bearer('ADMIN'))
        .send({ username: employee.username, password: credentials.password, fullName: ' Nguyen Van An ', role: 'MANAGER' })
        .expect(201);

    expect(response.body).toEqual(employee);
    expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
        fullName: 'Nguyen Van An',
        role: { connect: { name: 'MANAGER' } },
    });
});

test.each(['MANAGER', 'CASHIER'])('%s cannot provision accounts', async (role) => {
    await request(app).post('/api/users').set('Authorization', bearer(role)).send(credentials).expect(403);
    expect(prisma.user.create).not.toHaveBeenCalled();
});

test('an unauthenticated request cannot provision accounts', async () => {
    await request(app).post('/api/users').send(credentials).expect(401);
    expect(prisma.user.create).not.toHaveBeenCalled();
});

test.each([
    { role: 'ADMIN' },
    { password: 'short' },
    { password: 'é'.repeat(37) },
    { username: '  ' },
])('rejects invalid employee data %j', async (fields) => {
    await request(app).post('/api/users').set('Authorization', bearer('ADMIN'))
        .send({ ...credentials, ...fields }).expect(400);
    expect(prisma.user.create).not.toHaveBeenCalled();
});

test('an existing username returns a conflict', async () => {
    prisma.user.create.mockRejectedValueOnce(Object.assign(new Error('Unique violation'), { code: 'P2002' }));
    await request(app).post('/api/users')
        .set('Authorization', bearer('ADMIN')).send(credentials).expect(409);
});

test('manager can read GET /api/users but cannot mutate users', async () => {
    prisma.user.findMany.mockResolvedValueOnce([
        { id: 2, username: 'cashier_01', fullName: 'An', role: { name: 'CASHIER' }, isActive: true, createdAt: '2026-12-01T00:00:00.000Z' },
    ]);
    const list = await request(app).get('/api/users').set('Authorization', bearer('MANAGER')).expect(200);
    expect(list.body.rows[0].role).toBe('CASHIER');
    await request(app).patch('/api/users/2').set('Authorization', bearer('MANAGER')).send({ isActive: false }).expect(403);
    await request(app).patch('/api/users/2/reset-password').set('Authorization', bearer('MANAGER')).send({ newPassword: 'new-strong-password' }).expect(403);
});

test('admin can list, update, deactivate (revoking tokens), and reset employee password', async () => {
    prisma.user.findMany.mockResolvedValueOnce([
        { id: 2, username: 'cashier_01', fullName: 'An', role: { name: 'CASHIER' }, isActive: true, createdAt: '2026-12-01T00:00:00.000Z' },
    ]);
    const list = await request(app).get('/api/users?role=CASHIER&isActive=true')
        .set('Authorization', bearer('ADMIN')).expect(200);
    expect(list.body).toMatchObject({ page: 1, pageSize: 20, hasMore: false });
    expect(list.body.rows).toHaveLength(1);
    expect(prisma.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { role: { name: 'CASHIER' }, isActive: true },
    }));

    await request(app).patch('/api/users/1').set('Authorization', bearer('ADMIN'))
        .send({ isActive: false }).expect(400);
    await request(app).patch('/api/users/1').set('Authorization', bearer('ADMIN'))
        .send({ role: 'CASHIER' }).expect(400);

    prisma.user.findUnique.mockResolvedValueOnce({ id: 9, role: { name: 'ADMIN' } });
    await request(app).patch('/api/users/9').set('Authorization', bearer('ADMIN'))
        .send({ isActive: false }).expect(403);

    prisma.user.findUnique.mockResolvedValueOnce({ id: 2, role: { name: 'CASHIER' } });
    prisma.user.update.mockResolvedValueOnce({ id: 2, username: 'cashier_01', fullName: 'An', role: { name: 'MANAGER' }, isActive: false });
    prisma.refreshToken.deleteMany.mockResolvedValueOnce({ count: 2 });
    const updated = await request(app).patch('/api/users/2').set('Authorization', bearer('ADMIN'))
        .send({ role: 'MANAGER', isActive: false }).expect(200);
    expect(updated.body).toMatchObject({ id: 2, role: 'MANAGER', isActive: false });
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 2 } });

    prisma.user.findUnique.mockResolvedValueOnce({ id: 2, role: { name: 'MANAGER' } });
    prisma.user.update.mockResolvedValueOnce({});
    prisma.refreshToken.deleteMany.mockResolvedValueOnce({ count: 1 });
    await request(app).patch('/api/users/2/reset-password').set('Authorization', bearer('ADMIN'))
        .send({ newPassword: 'new-strong-password' }).expect(204);
    expect(prisma.refreshToken.deleteMany).toHaveBeenCalledTimes(2);
});
