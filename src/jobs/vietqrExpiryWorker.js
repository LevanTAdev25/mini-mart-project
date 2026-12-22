const { expireOverdueVietQROrders } = require('../modules/payments/payment.service');

let worker = null;
if (process.env.NODE_ENV !== 'test') {
    const { Worker } = require('bullmq');
    const { vietqrExpiryQueue, connection } = require('./queue');

    worker = new Worker('vietqr-expiry', async () => {
        const count = await expireOverdueVietQROrders();
        if (count > 0) console.log('Expired VietQR orders cancelled:', count);
    }, { connection });

    vietqrExpiryQueue.upsertJobScheduler(
        'vietqr-expiry-sweep',
        { pattern: '* * * * *' },
        { name: 'expire-vietqr' }
    ).catch((err) => {
        console.error('Failed to schedule VietQR expiry job:', err.message);
    });
}

module.exports = { worker, expireOverdueVietQROrders };
