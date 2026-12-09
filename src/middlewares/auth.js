const jwt = require('jsonwebtoken');

function auth(req, res, next) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ message: 'Missing token' });
    try {
        const claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        const sharedSecret = process.env.JWT_SECRET === process.env.JWT_REFRESH_SECRET;
        const legacyAccess = claims?.tokenUse === undefined && (!sharedSecret || typeof claims?.username === 'string');
        if (claims?.tokenUse !== 'access' && !legacyAccess) {
            return res.status(401).json({ message: 'Invalid token' });
        }
        req.user = claims;
        next();
    } catch {
        return res.status(401).json({ message: 'Invalid token' });
    }
}
module.exports = auth;
