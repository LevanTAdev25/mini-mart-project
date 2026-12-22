jest.mock('../src/config/prisma', () => ({
    productUnit: { findFirst: jest.fn(), update: jest.fn() },
    inventoryBatch: { aggregate: jest.fn() },
    $queryRaw: jest.fn(),
}));

const prisma = require('../src/config/prisma');
const { cached, bumpCache, setCacheClient, setUserRevokedBefore, getUserRevokedBefore, getAccessTokenTtlSeconds } = require('../src/config/cache');
const { getProductByBarcode, updateProductUnit } = require('../src/modules/products/product.service');
const { getSalesReport } = require('../src/modules/reports/report.service');

function createFakeRedis() {
    const store = new Map();
    return {
        store,
        get: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
        set: jest.fn(async (key, val) => { store.set(key, val); }),
        incr: jest.fn(async (key) => {
            const next = Number(store.get(key) || '0') + 1;
            store.set(key, String(next));
            return next;
        }),
    };
}

let fakeRedis;

beforeEach(() => {
    jest.resetAllMocks();
    fakeRedis = createFakeRedis();
    setCacheClient(fakeRedis);
});

afterAll(() => {
    setCacheClient(null);
});

test('cached stores on miss, serves on hit, and invalidates on bumpCache', async () => {
    const loader = jest.fn()
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 2 });

    await expect(cached('demo', 'item', 60, loader)).resolves.toEqual({ count: 1 });
    await expect(cached('demo', 'item', 60, loader)).resolves.toEqual({ count: 1 });
    expect(loader).toHaveBeenCalledTimes(1);
    expect(fakeRedis.set).toHaveBeenCalledWith('demo:v0:item', JSON.stringify({ count: 1 }), 'EX', 60);

    await bumpCache('demo');
    await expect(cached('demo', 'item', 60, loader)).resolves.toEqual({ count: 2 });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(fakeRedis.incr).toHaveBeenCalledWith('cache:v:demo');
});

test('cached never stores errors and fails open when Redis throws', async () => {
    const notFound = Object.assign(new Error('missing'), { status: 404 });
    await expect(cached('demo', 'err', 60, async () => { throw notFound; })).rejects.toMatchObject({ status: 404 });
    expect(fakeRedis.set).not.toHaveBeenCalled();

    fakeRedis.get.mockRejectedValueOnce(new Error('redis down'));
    fakeRedis.set.mockRejectedValueOnce(new Error('redis down'));
    const value = await cached('demo', 'ok', 60, async () => ({ live: true }));
    expect(value).toEqual({ live: true });
});

test('getProductByBarcode caches metadata while reading live stock every call', async () => {
    prisma.productUnit.findFirst.mockResolvedValueOnce({
        id: 8,
        unitName: 'bottle',
        conversionRate: 1,
        barcode: '8930001',
        price: '10000.00',
        product: { id: 3, sku: 'W1', name: 'Water', baseUnit: 'bottle', minStockThreshold: 5 },
    });
    prisma.inventoryBatch.aggregate
        .mockResolvedValueOnce({ _sum: { remainingQty: 12 } })
        .mockResolvedValueOnce({ _sum: { remainingQty: 9 } });

    const first = await getProductByBarcode('8930001');
    const second = await getProductByBarcode('8930001');

    expect(first.available_base_qty).toBe(12);
    expect(second.available_base_qty).toBe(9);
    expect(prisma.productUnit.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.inventoryBatch.aggregate).toHaveBeenCalledTimes(2);
    expect(fakeRedis.set).toHaveBeenCalledWith('catalog:v0:products:barcode:8930001', expect.any(String), 'EX', 600);

    prisma.productUnit.update.mockResolvedValueOnce({
        id: 8, unitName: 'bottle', conversionRate: 1, barcode: '8930001', price: '12000.00',
    });
    await updateProductUnit(3, 8, { price: 12000 });
    expect(fakeRedis.incr).toHaveBeenCalledWith('cache:v:catalog');
});

test('getSalesReport uses 900s TTL for past ranges and 120s TTL for current/future ranges', async () => {
    prisma.$queryRaw.mockResolvedValue([]);
    await getSalesReport({ from: '2020-01-01', to: '2020-01-31', groupBy: 'day' });
    await getSalesReport({ from: '2026-12-01', to: '2099-12-31', groupBy: 'day' });

    expect(fakeRedis.set).toHaveBeenNthCalledWith(
        1,
        'reports:v0:sales:2020-01-01:2020-01-31::day',
        expect.any(String),
        'EX',
        900
    );
    expect(fakeRedis.set).toHaveBeenNthCalledWith(
        2,
        'reports:v0:sales:2026-12-01:2099-12-31::day',
        expect.any(String),
        'EX',
        120
    );
});

test('setUserRevokedBefore and getUserRevokedBefore store millisecond cutoff with JWT TTL', async () => {
    const prev = process.env.JWT_EXPIRES;
    process.env.JWT_EXPIRES = '10m';
    try {
        expect(getAccessTokenTtlSeconds()).toBe(600);
        const ts = await setUserRevokedBefore(7, 1700000000000);
        expect(ts).toBe(1700000000000);
        expect(fakeRedis.set).toHaveBeenCalledWith('user:7:revoked_before', '1700000000000', 'EX', 600);
        await expect(getUserRevokedBefore(7)).resolves.toBe(1700000000000);
        await expect(getUserRevokedBefore(999)).resolves.toBeNull();
    } finally {
        if (prev === undefined) delete process.env.JWT_EXPIRES;
        else process.env.JWT_EXPIRES = prev;
    }
});
