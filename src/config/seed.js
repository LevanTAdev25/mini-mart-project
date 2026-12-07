const bcrypt = require('bcryptjs');
const pool = require('./db');

async function seedUser() {
    const username = process.env.SEED_USERNAME?.trim();
    const password = process.env.SEED_PASSWORD;
    const role = process.env.SEED_ROLE || 'MANAGER';

    if (!username || username.length > 50 || !password || bcrypt.truncates(password)) {
        throw new Error('Set SEED_USERNAME (up to 50 characters) and SEED_PASSWORD (up to 72 UTF-8 bytes)');
    }
    if (!['ADMIN', 'MANAGER', 'CASHIER'].includes(role)) {
        throw new Error('SEED_ROLE must be ADMIN, MANAGER, or CASHIER');
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await pool.query(
        `INSERT INTO users (username, password_hash, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (username) DO NOTHING`,
        [username, passwordHash, role]
    );
    console.log(result.rowCount === 1 ? 'Seed account created' : 'Seed account already exists');
}

seedUser()
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
