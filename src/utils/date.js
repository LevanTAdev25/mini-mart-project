const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const VN_TODAY_SQL = "(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date";

function todayVnString() {
    return new Date(Date.now() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

function todayVnDate() {
    return new Date(todayVnString());
}

function startOfDayVn(dateStr) {
    return new Date(`${dateStr}T00:00:00+07:00`);
}

function nextDayVn(dateStr) {
    const d = startOfDayVn(dateStr);
    d.setUTCDate(d.getUTCDate() + 1);
    return d;
}

module.exports = { VN_TODAY_SQL, todayVnString, todayVnDate, startOfDayVn, nextDayVn };
