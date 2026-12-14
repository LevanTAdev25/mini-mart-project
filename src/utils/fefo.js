/**
 * batches: [{id, remaining_qty, import_price, expiry_date}]
 * qtyBase: số lượng cần bán (đã quy về base unit)
 * Trả về: { allocations: [{batch_id, take, import_price, cogs}], totalCogs }
 */
function allocateFEFO(batches, qtyBase) {
    const sorted = [...batches].sort((a, b) => {
        const expiryA = a.expiry_date == null ? Infinity : new Date(a.expiry_date).getTime();
        const expiryB = b.expiry_date == null ? Infinity : new Date(b.expiry_date).getTime();
        return expiryA - expiryB || a.id - b.id;
    });
    let remaining = qtyBase;
    const allocations = [];
    let totalCogs = 0;

    for (const b of sorted) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, b.remaining_qty);
        if (take <= 0) continue;
        const cogs = take * Number(b.import_price);
        allocations.push({
            batch_id: b.id,
            take,
            import_price: b.import_price,
            cogs,
        });
        totalCogs += cogs;
        remaining -= take;
    }

    if (remaining > 0) {
        const err = new Error('Số lượng hàng tồn kho không đủ.');
        err.status = 409;
        throw err;
    }
    return { allocations, totalCogs };
}
module.exports = { allocateFEFO };
