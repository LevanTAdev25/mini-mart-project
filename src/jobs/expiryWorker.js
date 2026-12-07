const { Worker } = require('bullmq');
const pool = require('../config/db');
const { connection } = require('./queue');

const worker = new Worker('expiry', async () => {
    const expired = await pool.query(
        `UPDATE inventory_batches
        SET status='EXPIRED'
      WHERE expiry_date IS NOT NULL AND expiry_date <= NOW() AND status='ACTIVE'
      RETURNING id`
    );
    // TODO: ghi stock_movements EXPIRED_WRITEOFF nếu cần, và tạo notification
    console.log('Expired batches updated:', expired.rowCount);
}, { connection });

module.exports = worker;