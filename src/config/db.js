const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5432,
    user: process.env.DB_USER || 'admin',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'minimart',
    max: 20,
    idleTimeoutMillis: 30000,
});

pool.on('error', (err) => console.error('Unexpected PG error', err));

module.exports = pool;