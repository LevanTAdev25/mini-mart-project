const { allocateFEFO } = require('../src/utils/fefo');

test('FEFO trừ lô hết hạn trước', () => {
    const batches = [
        { id: 1, remaining_qty: 2, import_price: '10000', expiry_date: '2026-01-10' },
        { id: 2, remaining_qty: 5, import_price: '11000', expiry_date: '2026-01-05' },
    ];
    const { allocations } = allocateFEFO(batches, 4);
    expect(allocations[0].batch_id).toBe(2);
    expect(allocations[0].take).toBe(4);
});

test('FEFO trải qua 2 lô', () => {
    const batches = [
        { id: 1, remaining_qty: 2, import_price: '10000', expiry_date: '2026-01-10' },
        { id: 2, remaining_qty: 5, import_price: '11000', expiry_date: '2026-01-05' },
    ];
    const { allocations } = allocateFEFO(batches, 6);
    expect(allocations.map(({ batch_id, take }) => [batch_id, take])).toEqual([
        [2, 5],
        [1, 1],
    ]);
});
test('FEFO uses undated batches after dated batches', () => {
    const batches = [
        { id: 1, remaining_qty: 2, import_price: '10000', expiry_date: null },
        { id: 2, remaining_qty: 2, import_price: '11000', expiry_date: '2026-01-05' },
    ];
    const { allocations } = allocateFEFO(batches, 1);
    expect(allocations[0].batch_id).toBe(2);
});
