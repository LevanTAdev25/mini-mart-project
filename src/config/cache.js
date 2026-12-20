const Redis = require('ioredis');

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

module.exports = { cached, bumpCache, setCacheClient };
