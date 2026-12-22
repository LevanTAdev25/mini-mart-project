jest.mock('../src/config/prisma', () => ({
    $transaction: jest.fn(),
    payment: { aggregate: jest.fn() },
    shift: { update: jest.fn() },
    order: { findFirst: jest.fn(), create: jest.fn() },
    productUnit: { findMany: jest.fn() },
    inventoryBatch: { update: jest.fn() },
    stockMovement: { createMany: jest.fn() },
}));

const prisma = require('../src/config/prisma');
const { checkout } = require('../src/modules/pos/pos.service');
const { closeShift } = require('../src/modules/shift/shift.service');
const { createHash } = require('node:crypto');

const request = {
    cashierId: 2,
    shiftId: 5,
    items: [{ unit_id: 1, qty: 1 }, { unit_id: 2, qty: 1 }],
    payments: [{ method: 'CASH', amount: 0.3 }],
};

let tx;

beforeEach(() => {
    jest.resetAllMocks();
    tx = {
        $executeRaw: jest.fn().mockResolvedValue(0),
        $queryRaw: jest.fn().mockImplementation(async (strings) => {
            const sql = strings.join('?');
            if (sql.includes('FROM shifts')) return [{ id: 5, opening_cash: '0.10' }];
            if (sql.includes('FROM inventory_batches')) {
                return [
                    { id: 10, product_id: 7, remaining_qty: 2, expiry_date: '2099-01-01', import_price: '0.05' },
                    { id: 11, product_id: 7, remaining_qty: 2, expiry_date: null, import_price: '0.07' },
                ];
            }
            return [];
        }),
        order: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockResolvedValue({ id: 42n }),
            aggregate: jest.fn().mockResolvedValue({ _sum: { total: '0.00' } }),
        },
        productUnit: {
            findMany: jest.fn().mockResolvedValue([
                { id: 1, productId: 7, conversionRate: 1, price: '0.10' },
                { id: 2, productId: 7, conversionRate: 2, price: '0.20' },
            ]),
        },
        inventoryBatch: { update: jest.fn().mockResolvedValue({}) },
        stockMovement: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
        payment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: '0.20' } }) },
        shift: { update: jest.fn().mockResolvedValue({}) },
    };
    prisma.$transaction.mockImplementation((fn) => fn(tx));
});

test('checkout reconciles decimals and allocates units of the same product against shared stock', async () => {
    await expect(checkout(request)).resolves.toMatchObject({ orderId: '42', total: 0.3 });
    expect(tx.stockMovement.createMany).toHaveBeenCalledWith({
        data: [
            { productId: 7, batchId: 10, type: 'SALE', qtyChange: -1, beforeQty: 2, afterQty: 1, referenceType: 'ORDER', referenceId: 42n, createdBy: 2, unitCost: '0.05' },
            { productId: 7, batchId: 10, type: 'SALE', qtyChange: -1, beforeQty: 1, afterQty: 0, referenceType: 'ORDER', referenceId: 42n, createdBy: 2, unitCost: '0.05' },
            { productId: 7, batchId: 11, type: 'SALE', qtyChange: -1, beforeQty: 2, afterQty: 1, referenceType: 'ORDER', referenceId: 42n, createdBy: 2, unitCost: '0.07' },
        ],
    });
});

test('checkout rejects a payment mismatch before allocating stock or writing an order', async () => {
    const underpayment = { ...request, payments: [{ method: 'CASH', amount: 0.29 }] };
    await expect(checkout(underpayment)).rejects.toMatchObject({ status: 400 });
    expect(tx.$queryRaw.mock.calls.some(([strings]) => strings.join('?').includes('FROM inventory_batches'))).toBe(false);
    expect(tx.order.create).not.toHaveBeenCalled();
});

test('repeated cart lines cannot allocate more than the available stock', async () => {
    const items = [{ unit_id: 2, qty: 1 }, { unit_id: 2, qty: 2 }];
    const payments = [{ method: 'BANK', amount: 0.60 }];
    await expect(checkout({ ...request, items, payments })).rejects.toMatchObject({ status: 409 });
    expect(tx.order.create).not.toHaveBeenCalled();
});

test('checkout can use all available stock across selling units', async () => {
    const items = [{ unit_id: 1, qty: 2 }, { unit_id: 2, qty: 1 }];
    const payments = [{ method: 'CASH', amount: 0.4 }];

    await expect(checkout({ ...request, items, payments })).resolves.toMatchObject({ total: 0.4 });
    expect(tx.inventoryBatch.update).toHaveBeenCalledWith({ where: { id: 10 }, data: { remainingQty: 0 } });
    expect(tx.inventoryBatch.update).toHaveBeenCalledWith({ where: { id: 11 }, data: { remainingQty: 0 } });
});

test('checkout rejects a cart that exceeds stock by one base unit', async () => {
    const items = [{ unit_id: 1, qty: 3 }, { unit_id: 2, qty: 1 }];
    const payments = [{ method: 'CASH', amount: 0.5 }];

    await expect(checkout({ ...request, items, payments })).rejects.toMatchObject({ status: 409 });
    expect(tx.order.create).not.toHaveBeenCalled();
});

test('a retry returns the saved sale before checking whether the shift is still open', async () => {
    const { shiftId, items, payments } = request;
    const fingerprint = createHash('sha256').update(JSON.stringify({ shiftId, items, payments })).digest('hex');
    tx.order.findFirst.mockResolvedValueOnce({
        id: 42n, orderCode: 'ORD42', total: '0.30', checkoutFingerprint: fingerprint,
    });

    await expect(checkout({ ...request, idempotencyKey: 'original' }))
        .resolves.toEqual({ orderId: '42', orderCode: 'ORD42', total: 0.3 });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw.mock.calls[0][0].join('?')).toContain('pg_advisory_xact_lock');
    expect(tx.$executeRaw.mock.calls[0].slice(1)).toEqual([2, 'original']);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
});

test('the same checkout key with different data returns a conflict', async () => {
    tx.order.findFirst.mockResolvedValueOnce({ checkoutFingerprint: 'different' });

    await expect(checkout({ ...request, idempotencyKey: 'original' })).rejects.toMatchObject({ status: 409 });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
});

test('shift closes without a variance when decimal cash totals match', async () => {
    await expect(closeShift({ cashierId: 2, shiftId: 5, actualCash: 0.3 }))
        .resolves.toEqual({ expected: 0.3, actual: 0.3, variance: 0 });
    expect(tx.shift.update).toHaveBeenCalledWith({
        where: { id: 5 },
        data: expect.objectContaining({
            actualCash: '0.30',
            expectedCash: '0.30',
            variance: '0.00',
            note: null,
            status: 'CLOSED',
        }),
    });
});

test('checkout applies discountAmount for manager with reason and blocks cashier over cap', async () => {
    const tooMuch = { ...request, discountAmount: 0.31, discountReason: 'Khuyến mãi', payments: [{ method: 'CASH', amount: 0 }] };
    await expect(checkout({ ...tooMuch, actorRole: 'MANAGER' })).rejects.toMatchObject({ status: 400 });

    // Default cashier cap is 0%
    const cashierDiscount = { ...request, actorRole: 'CASHIER', discountAmount: 0.05, discountReason: 'Tự giảm', payments: [{ method: 'CASH', amount: 0.25 }] };
    await expect(checkout(cashierDiscount)).rejects.toMatchObject({ status: 403 });

    // Manager without reason rejected
    const missingReason = { ...request, actorRole: 'MANAGER', discountAmount: 0.05, payments: [{ method: 'CASH', amount: 0.25 }] };
    await expect(checkout(missingReason)).rejects.toMatchObject({ status: 400 });

    // Manager with reason succeeds
    const discounted = { ...request, actorRole: 'MANAGER', discountAmount: 0.05, discountReason: 'Khách VIP', payments: [{ method: 'CASH', amount: 0.25 }] };
    await expect(checkout(discounted)).resolves.toMatchObject({ orderId: '42', total: 0.25 });
    expect(tx.order.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ subtotal: '0.30', discountTotal: '0.05', discountReason: 'Khách VIP', total: '0.25' }),
    }));
});

test('checkout allows empty payments for 0đ order and rejects non-empty payments for 0đ order', async () => {
    const free = { ...request, actorRole: 'MANAGER', discountAmount: 0.3, discountReason: 'Tặng khách', payments: [] };
    await expect(checkout(free)).resolves.toMatchObject({ orderId: '42', total: 0 });

    const invalidFree = { ...request, actorRole: 'MANAGER', discountAmount: 0.3, discountReason: 'Tặng khách', payments: [{ method: 'CASH', amount: 0.01 }] };
    await expect(checkout(invalidFree)).rejects.toMatchObject({ status: 400 });
});

test('closeShift subtracts cash refunds paid from the shift without double counting', async () => {
    // Opening 0.10 + cashIn 0.20 (COMPLETED + REFUNDED) - cashOut 0.05 (refunded in this shift) = 0.25
    tx.order.aggregate.mockResolvedValueOnce({ _sum: { total: '0.05' } });
    await expect(closeShift({ cashierId: 2, shiftId: 5, actualCash: 0.25 }))
        .resolves.toEqual({ expected: 0.25, actual: 0.25, variance: 0 });
    expect(tx.payment.aggregate).toHaveBeenCalledWith({
        _sum: { amount: true },
        where: { method: 'CASH', order: { shiftId: 5, status: { in: ['COMPLETED', 'REFUNDED'] } } },
    });
    expect(tx.order.aggregate).toHaveBeenCalledWith({
        _sum: { total: true },
        where: { status: 'REFUNDED', refundMethod: 'CASH', refundShiftId: 5 },
    });
});
