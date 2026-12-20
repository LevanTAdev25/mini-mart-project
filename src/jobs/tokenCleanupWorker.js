const { Worker } = require('bullmq');
const { cleanupExpiredTokens } = require('../modules/auth/auth.service');
const { tokenCleanupQueue, connection } = require('./queue');

const worker = new Worker('refresh-token-cleanup', async () => {
    const count = await cleanupExpiredTokens();
    console.log('Expired refresh tokens deleted:', count);
}, { connection });

tokenCleanupQueue.upsertJobScheduler(
    'daily-refresh-token-cleanup',
    { pattern: '0 3 * * *' },
    { name: 'cleanup' }
).catch((err) => {
    console.error('Failed to schedule refresh token cleanup job:', err.message);
});

module.exports = worker;
