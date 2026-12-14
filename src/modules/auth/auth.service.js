const pool = require('../../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

function signAccessToken(user) {
    return jwt.sign(
        { id: user.id, role: user.role, username: user.username, tokenUse: 'access' },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRES || '15m' }
    );
}

async function login(username, password) {
    const { rows } = await pool.query(
        'SELECT id, username, password_hash, role FROM users WHERE username=$1 AND is_active=TRUE',
        [username]
    );
    const user = rows[0];
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
        const err = new Error('Tên đăng nhập hoặc mật khẩu không đúng.');
        err.status = 401;
        throw err;
    }
    const accessToken = signAccessToken(user);
    const refreshToken = jwt.sign(
        { id: user.id, role: user.role, tokenUse: 'refresh' },
        process.env.JWT_REFRESH_SECRET,
        { expiresIn: process.env.JWT_REFRESH_EXPIRES || '7d' }
    );
    return { accessToken, refreshToken, user: { id: user.id, role: user.role } };
}

async function refreshAccessToken(token) {
    const invalidToken = () => Object.assign(new Error('Mã làm mới phiên đăng nhập không hợp lệ hoặc đã hết hạn.'), { status: 401 });
    let claims;
    try {
        claims = jwt.verify(token, process.env.JWT_REFRESH_SECRET, { algorithms: ['HS256'] });
    } catch {
        throw invalidToken();
    }
    const legacyRefresh = claims?.tokenUse === undefined && claims?.username === undefined;
    if (!Number.isInteger(claims?.id) || claims.id < 1 || claims.id > 2147483647
        || !Number.isFinite(claims.exp)
        || (claims.tokenUse !== 'refresh' && !legacyRefresh)) {
        throw invalidToken();
    }
    const { rows: [user] } = await pool.query(
        'SELECT id, username, role FROM users WHERE id=$1 AND is_active=TRUE',
        [claims.id]
    );
    if (!user) throw invalidToken();
    return { accessToken: signAccessToken(user) };
}

module.exports = { login, refreshAccessToken };
