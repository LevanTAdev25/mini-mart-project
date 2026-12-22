const mockPrisma = {
    role: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
    },
};
jest.mock('../src/config/prisma', () => mockPrisma);

const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../src/app');
const prisma = require('../src/config/prisma');

const accessSecret = 'test-roles-access-secret';
const bearer = (role) => 'Bearer ' + jwt.sign({ id: 1, role }, accessSecret);

const sampleRole = (overrides = {}) => ({
    id: 4,
    name: 'WAREHOUSE',
    description: 'Nhan vien kho',
    createdAt: '2026-12-01T00:00:00.000Z',
    _count: { users: 0 },
    ...overrides,
});

beforeAll(() => {
    jest.replaceProperty(process, 'env', {
        ...process.env,
        JWT_SECRET: accessSecret,
        JWT_EXPIRES: '15m',
    });
});

beforeEach(() => jest.resetAllMocks());
afterAll(() => jest.restoreAllMocks());

test('unauthenticated requests return 401', async () => {
    await request(app).get('/api/roles').expect(401);
    await request(app).get('/api/roles/1').expect(401);
    await request(app).post('/api/roles').send({ name: 'WAREHOUSE' }).expect(401);
    await request(app).patch('/api/roles/4').send({ description: 'X' }).expect(401);
    await request(app).delete('/api/roles/4').expect(401);
});

test('CASHIER is forbidden from all role endpoints', async () => {
    const auth = bearer('CASHIER');
    await request(app).get('/api/roles').set('Authorization', auth).expect(403);
    await request(app).get('/api/roles/1').set('Authorization', auth).expect(403);
    await request(app).post('/api/roles').set('Authorization', auth).send({ name: 'WAREHOUSE' }).expect(403);
    await request(app).patch('/api/roles/4').set('Authorization', auth).send({ description: 'X' }).expect(403);
    await request(app).delete('/api/roles/4').set('Authorization', auth).expect(403);
});

test('MANAGER can read roles but cannot create, update, or delete', async () => {
    const auth = bearer('MANAGER');
    prisma.role.findMany.mockResolvedValueOnce([sampleRole({ id: 1, name: 'ADMIN', _count: { users: 1 } })]);
    const list = await request(app).get('/api/roles').set('Authorization', auth).expect(200);
    expect(list.body).toEqual([{
        id: 1,
        name: 'ADMIN',
        description: 'Nhan vien kho',
        createdAt: '2026-12-01T00:00:00.000Z',
        userCount: 1,
    }]);

    prisma.role.findUnique.mockResolvedValueOnce(sampleRole({ id: 4 }));
    const one = await request(app).get('/api/roles/4').set('Authorization', auth).expect(200);
    expect(one.body).toMatchObject({ id: 4, name: 'WAREHOUSE', userCount: 0 });

    await request(app).post('/api/roles').set('Authorization', auth).send({ name: 'WAREHOUSE' }).expect(403);
    await request(app).patch('/api/roles/4').set('Authorization', auth).send({ description: 'X' }).expect(403);
    await request(app).delete('/api/roles/4').set('Authorization', auth).expect(403);
});

test('ADMIN get role handles invalid id and 404', async () => {
    const auth = bearer('ADMIN');
    await request(app).get('/api/roles/abc').set('Authorization', auth).expect(400);
    prisma.role.findUnique.mockResolvedValueOnce(null);
    await request(app).get('/api/roles/99').set('Authorization', auth).expect(404);
});

test('ADMIN creates role and handles invalid payload and duplicate 409', async () => {
    const auth = bearer('ADMIN');
    await request(app).post('/api/roles').set('Authorization', auth).send({ name: 'warehouse' }).expect(400);
    await request(app).post('/api/roles').set('Authorization', auth).send({ name: 'A' }).expect(400);
    await request(app).post('/api/roles').set('Authorization', auth).send({ name: 'VALID_ROLE', extra: 1 }).expect(400);

    prisma.role.create.mockResolvedValueOnce(sampleRole());
    const created = await request(app).post('/api/roles').set('Authorization', auth)
        .send({ name: ' WAREHOUSE ', description: ' Nhan vien kho ' }).expect(201);
    expect(created.body).toMatchObject({ id: 4, name: 'WAREHOUSE', description: 'Nhan vien kho', userCount: 0 });
    expect(prisma.role.create).toHaveBeenCalledWith(expect.objectContaining({
        data: { name: 'WAREHOUSE', description: 'Nhan vien kho' },
    }));

    prisma.role.create.mockRejectedValueOnce(Object.assign(new Error('Unique'), { code: 'P2002' }));
    await request(app).post('/api/roles').set('Authorization', auth).send({ name: 'WAREHOUSE' }).expect(409);
});

test('ADMIN updates role, enforces system role rename protection, and handles 400/404/409', async () => {
    const auth = bearer('ADMIN');
    await request(app).patch('/api/roles/4').set('Authorization', auth).send({}).expect(400);
    await request(app).patch('/api/roles/0').set('Authorization', auth).send({ description: 'X' }).expect(400);

    prisma.role.findUnique.mockResolvedValueOnce(null);
    await request(app).patch('/api/roles/99').set('Authorization', auth).send({ description: 'X' }).expect(404);

    prisma.role.findUnique.mockResolvedValueOnce({ id: 1, name: 'ADMIN' });
    await request(app).patch('/api/roles/1').set('Authorization', auth).send({ name: 'SUPER_ADMIN' }).expect(409);
    expect(prisma.role.update).not.toHaveBeenCalled();

    prisma.role.findUnique.mockResolvedValueOnce({ id: 1, name: 'ADMIN' });
    prisma.role.update.mockResolvedValueOnce(sampleRole({ id: 1, name: 'ADMIN', description: 'Cap nhat mo ta' }));
    const sysUpdated = await request(app).patch('/api/roles/1').set('Authorization', auth)
        .send({ description: 'Cap nhat mo ta' }).expect(200);
    expect(sysUpdated.body).toMatchObject({ id: 1, name: 'ADMIN', description: 'Cap nhat mo ta' });

    prisma.role.findUnique.mockResolvedValueOnce({ id: 4, name: 'WAREHOUSE' });
    prisma.role.update.mockRejectedValueOnce(Object.assign(new Error('Unique'), { code: 'P2002' }));
    await request(app).patch('/api/roles/4').set('Authorization', auth).send({ name: 'MANAGER' }).expect(409);

    prisma.role.findUnique.mockResolvedValueOnce({ id: 4, name: 'WAREHOUSE' });
    prisma.role.update.mockResolvedValueOnce(sampleRole({ name: 'STOCK_KEEPER', description: null }));
    const customUpdated = await request(app).patch('/api/roles/4').set('Authorization', auth)
        .send({ name: 'STOCK_KEEPER', description: null }).expect(200);
    expect(customUpdated.body).toMatchObject({ id: 4, name: 'STOCK_KEEPER', description: null });
});

test('ADMIN deletes custom role and blocks deleting system or in-use roles', async () => {
    const auth = bearer('ADMIN');
    await request(app).delete('/api/roles/bad').set('Authorization', auth).expect(400);

    prisma.role.findUnique.mockResolvedValueOnce(null);
    await request(app).delete('/api/roles/99').set('Authorization', auth).expect(404);

    prisma.role.findUnique.mockResolvedValueOnce({ id: 2, name: 'MANAGER', _count: { users: 0 } });
    await request(app).delete('/api/roles/2').set('Authorization', auth).expect(409);
    expect(prisma.role.delete).not.toHaveBeenCalled();

    prisma.role.findUnique.mockResolvedValueOnce({ id: 4, name: 'WAREHOUSE', _count: { users: 3 } });
    await request(app).delete('/api/roles/4').set('Authorization', auth).expect(409);
    expect(prisma.role.delete).not.toHaveBeenCalled();

    prisma.role.findUnique.mockResolvedValueOnce({ id: 4, name: 'WAREHOUSE', _count: { users: 0 } });
    prisma.role.delete.mockResolvedValueOnce({});
    await request(app).delete('/api/roles/4').set('Authorization', auth).expect(204);
});
