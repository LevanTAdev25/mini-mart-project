const redis = require('../config/redis');

function idempotency() {
    return async (req, res, next) => {
        const key = req.headers['idempotency-key'];
        if (!key) return next(); // hoặc trả 400 nếu bắt buộc

        const redisKey = `idem:checkout:${req.user.id}:${key}`;
        const cached = await redis.get(redisKey);
        if (cached) {
            const data = JSON.parse(cached);
            return res.status(data.status).json(data.body);
        }

        // Hook để lưu response sau khi controller trả về
        const originalJson = res.json.bind(res);
        res.json = (body) => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
                redis.set(redisKey, JSON.stringify({ status: res.statusCode, body }), 'EX', 86400)
                    .catch((error) => console.error('Could not cache checkout response', error));
            }
            return originalJson(body);
        };
        next();
    };
}
module.exports = idempotency;