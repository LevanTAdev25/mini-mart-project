// Chuyển string từ pg về số an toàn (để hiển thị); khi ghi DB luôn dùng string/param
const toNum = (v) => (v == null ? 0 : Number(v));
const toMoney = (v) => {
    const n = Number(v);
    if (Number.isNaN(n)) throw new Error('Invalid money value');
    return n.toFixed(2); // dùng khi ghi DB
};
module.exports = { toNum, toMoney };