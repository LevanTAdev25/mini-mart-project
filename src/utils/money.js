const toMoney = (v) => {
    if (v != null && typeof v === 'object' && typeof v.toFixed === 'function') {
        return v.toFixed(2);
    }
    const n = Number(v);
    if (Number.isNaN(n)) throw new Error('Invalid money value');
    return n.toFixed(2); // dùng khi ghi DB
};

// PostgreSQL returns NUMERIC values as exact decimal strings.
const toCents = (value) => Number((typeof value === 'string' ? value : toMoney(value)).replace('.', ''));
const fromCents = (value) => value / 100;
const maxCents = 999999999999999;
const maxAmount = fromCents(maxCents);

module.exports = { toMoney, toCents, fromCents, maxCents, maxAmount };
