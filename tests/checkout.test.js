jest.mock('../src/config/db', () => ({ connect: jest.fn() }));

const pool = require('../src/config/db');
const { checkout } = require('../src/modules/pos/pos.service');
const { closeShift } = require('../src/modules/shift/shift.service');
const { createHash } = require('node:crypto');

const request = {
    cashierId: 2,
    shiftId: 5,
    items: [{ unit_id: 1, qty: 1 }, { unit_id: 2, qty: 1 }],
    payments: [{ method: 'CASH', amount: 0.3 }],
};

let client;

beforeEach(() => {
    client = { query: jest.fn(), release: jest.fn() };
    pool.connect.mockResolvedValue(client);
    client.query.mockImplementation(async (sql) => {
        if (sql.includes('FROM shifts')) return { rowCount: 1, rows: [{ opening_cash: '0.10' }] };
        if (sql.includes('SUM(p.amount)')) return { rows: [{ cash_revenue: '0.20' }] };
        if (sql.includes('FROM product_units')) {
            return { rows: [
                { id: 1, product_id: 7, conversion_rate: 1, price: '0.10' },
                { id: 2, product_id: 7, conversion_rate: 2, price: '0.20' },
            ] };
        }
        if (sql.includes('FROM inventory_batches')) {
            return { rows: [
                { id: 10, product_id: 7, remaining_qty: 2, expiry_date: '2099-01-01', import_price: '0.05' },
                { id: 11, product_id: 7, remaining_qty: 2, expiry_date: null, import_price: '0.07' },
            ] };
        }
        if (sql.includes('INSERT INTO orders')) return { rows: [{ id: '42' }] };
        return { rows: [] };
    });
});

test('checkout reconciles decimals and allocates units of the same product against shared stock', async () => {
    await expect(checkout(request)).resolves.toMatchObject({ orderId: '42', total: 0.3 });
    expect(client.query.mock.calls
        .filter(([sql]) => sql.includes('INSERT INTO stock_movements'))
        .map(([, values]) => values)
    ).toEqual([
        [7, 10, -1, 2, 1, '42', 2, '0.05'],
        [7, 10, -1, 1, 0, '42', 2, '0.05'],
        [7, 11, -1, 2, 1, '42', 2, '0.07'],
    ]);
    expect(client.query).toHaveBeenLastCalledWith('COMMIT');
});

test('checkout rejects a payment mismatch before allocating stock or writing an order', async () => {
    const underpayment = { ...request, payments: [{ method: 'CASH', amount: 0.29 }] };
    await expect(checkout(underpayment)).rejects.toMatchObject({ status: 400 });
    expect(client.query).not.toHaveBeenCalledWith(expect.stringContaining('FROM inventory_batches'), expect.anything());
    expect(client.query).not.toHaveBeenCalledWith(expect.stringContaining('INSERT INTO orders'), expect.anything());
    expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
});

test('repeated cart lines cannot allocate more than the available stock', async () => {
    const items = [{ unit_id: 2, qty: 1 }, { unit_id: 2, qty: 2 }];
    const payments = [{ method: 'BANK', amount: 0.60 }];
    await expect(checkout({ ...request, items, payments })).rejects.toMatchObject({ status: 409 });
    expect(client.query).not.toHaveBeenCalledWith(expect.stringContaining('INSERT INTO orders'), expect.anything());
    expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
});

test('checkout can use all available stock across selling units', async () => {
    const items = [{ unit_id: 1, qty: 2 }, { unit_id: 2, qty: 1 }];
    const payments = [{ method: 'CASH', amount: 0.4 }];

    await expect(checkout({ ...request, items, payments })).resolves.toMatchObject({ total: 0.4 });
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('UPDATE inventory_batches'), [0, 10]);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('UPDATE inventory_batches'), [0, 11]);
    expect(client.query).toHaveBeenLastCalledWith('COMMIT');
});

test('checkout rejects a cart that exceeds stock by one base unit', async () => {
    const items = [{ unit_id: 1, qty: 3 }, { unit_id: 2, qty: 1 }];
    const payments = [{ method: 'CASH', amount: 0.5 }];

    await expect(checkout({ ...request, items, payments })).rejects.toMatchObject({ status: 409 });
    expect(client.query).not.toHaveBeenCalledWith(expect.stringContaining('INSERT INTO orders'), expect.anything());
    expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
});

test('a retry returns the saved sale before checking whether the shift is still open', async () => {
    const { shiftId, items, payments } = request;
    const fingerprint = createHash('sha256').update(JSON.stringify({ shiftId, items, payments })).digest('hex');
    client.query
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({
            rows: [{ id: '42', order_code: 'ORD42', total: '0.30', checkout_fingerprint: fingerprint }],
        });

    await expect(checkout({ ...request, idempotencyKey: 'original' }))
        .resolves.toEqual({ orderId: '42', orderCode: 'ORD42', total: 0.3 });
    expect(client.query).toHaveBeenNthCalledWith(2, expect.stringContaining('pg_advisory_xact_lock'), [2, 'original']);
    expect(client.query).not.toHaveBeenCalledWith(expect.stringContaining('FROM shifts'), expect.anything());
    expect(client.query).toHaveBeenLastCalledWith('COMMIT');
});

test('the same checkout key with different data returns a conflict', async () => {
    client.query
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({ rows: [{ checkout_fingerprint: 'different' }] });

    await expect(checkout({ ...request, idempotencyKey: 'original' })).rejects.toMatchObject({ status: 409 });
    expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
});

test('shift closes without a variance when decimal cash totals match', async () => {
    await expect(closeShift({ cashierId: 2, shiftId: 5, actualCash: 0.3 }))
        .resolves.toEqual({ expected: 0.3, actual: 0.3, variance: 0 });
    expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE shifts'),
        ['0.30', '0.30', '0.00', null, 'CLOSED', 5]
    );
});
