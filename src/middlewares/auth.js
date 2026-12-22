const jwt = require('jsonwebtoken');
const prisma = require('../config/prisma');
const { getUserRevokedBefore } = require('../config/cache');

const unauthorized = (res) => res.status(401).json({ message: 'Mã xác thực không hợp lệ hoặc đã hết hạn.' });

async function auth(req, res, next) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ message: 'Thiếu mã xác thực. Vui lòng đăng nhập.' });

    let claims;
    try {
        claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    } catch {
        return unauthorized(res);
    }

    const sharedSecret = process.env.JWT_SECRET === process.env.JWT_REFRESH_SECRET;
    const legacyAccess = claims?.tokenUse === undefined && (!sharedSecret || typeof claims?.username === 'string');
    if (claims?.tokenUse !== 'access' && !legacyAccess) {
        return unauthorized(res);
    }

    const userId = claims.sub ?? claims.id;
    let revokedBefore = null;
    let redisFailed = false;
    if (userId != null) {
        try {
            revokedBefore = await getUserRevokedBefore(userId);
        } catch {
            redisFailed = true;
        }
    }

    if (redisFailed) {
        const numericId = Number(userId);
        if (!Number.isInteger(numericId) || numericId < 1 || numericId > 2147483647) {
            return unauthorized(res);
        }
        const user = await prisma.user.findUnique({
            where: { id: numericId },
            select: { isActive: true, role: { select: { name: true } } },
        });
        if (!user || user.isActive !== true || user.role?.name !== claims.role) {
            return unauthorized(res);
        }
    } else if (revokedBefore !== null && (typeof claims.iat_ms !== 'number' || claims.iat_ms < revokedBefore)) {
        return unauthorized(res);
    }

    req.user = claims;
    next();
}

module.exports = auth;
