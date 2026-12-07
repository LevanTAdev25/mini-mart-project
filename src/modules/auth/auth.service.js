const pool = require('../../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

async function login(username, password) {
    const { rows } = await pool.query(
        'SELECT id, username, password_hash, role FROM users WHERE username=$1 AND is_active=TRUE',
        [username]
    );
    const user = rows[0];
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
        const err = new Error('Invalid credentials');
        err.status = 401;
        throw err;
    }
    const accessToken = jwt.sign(
        { id: user.id, role: user.role, username: user.username },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRES || '15m' }
    );
    const refreshToken = jwt.sign(
        { id: user.id, role: user.role },
        process.env.JWT_REFRESH_SECRET,
        { expiresIn: process.env.JWT_REFRESH_EXPIRES || '7d' }
    );
    return { accessToken, refreshToken, user: { id: user.id, role: user.role } };
}

module.exports = { login };