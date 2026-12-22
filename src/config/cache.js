const Redis = require('ioredis');

const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86400 };

function getAccessTokenTtlSeconds() {
    const raw = String(process.env.JWT_EXPIRES || '15m').trim();
    const match = raw.match(/^(\d+)([smhd])?$/i);
    if (!match) return 900;
    const value = Number(match[1]);
    const unit = (match[2] || 's').toLowerCase();
    const seconds = value * UNIT_SECONDS[unit];
    return seconds > 0 ? seconds : 900;
}

function createClient() {
    const client = new Redis({
        host: process.env.REDIS_HOST || 'localhost',
        port: Number(process.env.REDIS_PORT || 6379),
        maxRetriesPerRequest: 1,
        connectTimeout: 500,
        commandTimeout: 500,
        enableOfflineQueue: false,
    });
    // Fail-open: never crash the process if Redis disconnects or restarts.
    client.on('error', () => {});
    return client;
}

let redis = process.env.NODE_ENV === 'test' ? null : createClient();

function setCacheClient(client) {
    redis = client;
}

async function cached(namespace, key, ttlSeconds, loader) {
    if (!redis) return loader();

    let fullKey = null;
    try {
        const version = (await redis.get(`cache:v:${namespace}`)) || '0';
        fullKey = `${namespace}:v${version}:${key}`;
        const hit = await redis.get(fullKey);
        if (hit !== null) return JSON.parse(hit);
    } catch {
        fullKey = null;
    }

    const value = await loader();
    if (fullKey && redis) {
        try {
            await redis.set(fullKey, JSON.stringify(value), 'EX', ttlSeconds);
        } catch {}
    }
    return value;
}

async function bumpCache(...namespaces) {
    if (!redis || namespaces.length === 0) return;
    await Promise.all(namespaces.map((ns) => redis.incr(`cache:v:${ns}`).catch(() => {})));
}

async function setUserRevokedBefore(userId, timestampMs = Date.now()) {
    if (redis) {
        await redis
            .set(`user:${userId}:revoked_before`, String(timestampMs), 'EX', getAccessTokenTtlSeconds())
            .catch(() => {});
    }
    return timestampMs;
}

async function getUserRevokedBefore(userId) {
    if (!redis) return null;
    const raw = await redis.get(`user:${userId}:revoked_before`);
    if (raw === null) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
}

module.exports = {
    cached,
    bumpCache,
    setCacheClient,
    getAccessTokenTtlSeconds,
    setUserRevokedBefore,
    getUserRevokedBefore,
};
