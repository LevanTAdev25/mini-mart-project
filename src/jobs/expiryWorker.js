const prisma = require('../config/prisma');
const { bumpCache } = require('../config/cache');
const { todayVnDate } = require('../utils/date');

async function expireOverdueBatches() {
    const today = todayVnDate();
    const count = await prisma.$transaction(async (tx) => {
        const batches = await tx.inventoryBatch.findMany({
            where: {
                status: 'ACTIVE',
                expiryDate: { not: null, lte: today },
            },
            select: { id: true, productId: true, remainingQty: true, importPrice: true },
        });
        if (batches.length === 0) return 0;

        await tx.inventoryBatch.updateMany({
            where: { id: { in: batches.map((b) => b.id) }, status: 'ACTIVE' },
            data: { status: 'EXPIRED', remainingQty: 0 },
        });

        const writeOffs = batches.filter((b) => b.remainingQty > 0);
        if (writeOffs.length > 0) {
            await tx.stockMovement.createMany({
                data: writeOffs.map((b) => ({
                    productId: b.productId,
                    batchId: b.id,
                    type: 'EXPIRED_WRITEOFF',
                    qtyChange: -b.remainingQty,
                    beforeQty: b.remainingQty,
                    afterQty: 0,
                    referenceType: 'EXPIRY_JOB',
                    unitCost: b.importPrice,
                    note: 'Tự động hủy lô hết hạn',
                })),
            });
        }
        return batches.length;
    });
    if (count > 0) await bumpCache('inventory', 'reports');
    return count;
}

let worker = null;
if (process.env.NODE_ENV !== 'test') {
    const { Worker } = require('bullmq');
    const { expiryQueue, connection } = require('./queue');

    worker = new Worker('expiry', async () => {
        const count = await expireOverdueBatches();
        console.log('Expired batches updated:', count);
    }, { connection });

    expiryQueue.upsertJobScheduler(
        'daily-expiry-check',
        { pattern: '0 1 * * *', tz: 'Asia/Ho_Chi_Minh' },
        { name: 'check-expiry' }
    ).catch((err) => {
        console.error('Failed to schedule expiry check job:', err.message);
    });
}

module.exports = { worker, expireOverdueBatches };
