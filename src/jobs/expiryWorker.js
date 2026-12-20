const { Worker } = require('bullmq');
const prisma = require('../config/prisma');
const { connection } = require('./queue');

const worker = new Worker('expiry', async () => {
    const expired = await prisma.inventoryBatch.updateMany({
        where: {
            expiryDate: { not: null, lte: new Date() },
            status: 'ACTIVE',
        },
        data: { status: 'EXPIRED' },
    });
    // TODO: ghi stock_movements EXPIRED_WRITEOFF nếu cần, và tạo notification
    console.log('Expired batches updated:', expired.count);
}, { connection });

module.exports = worker;