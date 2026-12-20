// src/modules/shifts/shift.service.js
const prisma = require('../../config/prisma');
const { fromCents, maxCents, toCents, toMoney } = require('../../utils/money');

async function cashRevenueForShift(db, shiftId) {
    const agg = await db.payment.aggregate({
        _sum: { amount: true },
        where: { method: 'CASH', order: { shiftId, status: 'COMPLETED' } },
    });
    return agg._sum.amount ?? '0.00';
}

const optionalMoney = (value) => (value == null ? null : toMoney(value));

async function getCurrentShift(cashierId) {
    const shift = await prisma.shift.findFirst({
        where: { cashierId, status: 'OPEN' },
        select: { id: true, openingCash: true, openedAt: true },
    });
    if (!shift) return null;

    const cashRevenue = await cashRevenueForShift(prisma, shift.id);
    const expectedCash = fromCents(toCents(shift.openingCash) + toCents(cashRevenue));
    return {
        shiftId: shift.id,
        openingCash: Number(shift.openingCash),
        openedAt: shift.openedAt,
        expectedCash,
    };
}

async function openShift(cashierId, openingCash) {
    try {
        const shift = await prisma.shift.create({
            data: { cashierId, openingCash: toMoney(openingCash) },
            select: { id: true },
        });
        return { shiftId: shift.id };
    } catch (e) {
        if (e?.code === 'P2002') {
            const err = new Error('Bạn đang có ca mở, không thể mở thêm.');
            err.status = 409;
            throw err;
        }
        throw e;
    }
}

async function closeShift({ shiftId, cashierId, actualCash, note }) {
    return prisma.$transaction(async (tx) => {
        const [shift] = await tx.$queryRaw`
            SELECT id, opening_cash FROM shifts
            WHERE id = ${shiftId} AND cashier_id = ${cashierId} AND status = 'OPEN'
            FOR UPDATE
        `;
        if (!shift) {
            const err = new Error('Ca này không mở hoặc không thuộc tài khoản của bạn.');
            err.status = 400;
            throw err;
        }

        const cashRevenue = await cashRevenueForShift(tx, shiftId);
        const expectedCents = toCents(shift.opening_cash) + toCents(cashRevenue);
        const actualCents = toCents(actualCash);
        const varianceCents = actualCents - expectedCents;
        if (expectedCents > maxCents || Math.abs(varianceCents) > maxCents) {
            throw Object.assign(new Error('Số tiền dự kiến hoặc mức chênh lệch của ca vượt giới hạn cho phép.'), { status: 409 });
        }
        const expected = fromCents(expectedCents);
        const actual = fromCents(actualCents);
        const variance = fromCents(varianceCents);

        if (variance !== 0 && !note) {
            const err = new Error('Vui lòng nhập ghi chú giải trình khi tiền trong két bị lệch.');
            err.status = 400;
            throw err;
        }

        await tx.shift.update({
            where: { id: shiftId },
            data: {
                actualCash: toMoney(actual),
                expectedCash: toMoney(expected),
                variance: toMoney(variance),
                note: note || null,
                status: variance === 0 ? 'CLOSED' : 'PENDING_APPROVAL',
                closedAt: new Date(),
            },
        });
        return { expected, actual, variance };
    });
}

async function listShiftHistory({ cashierId, status, page, pageSize }) {
    const where = {};
    if (cashierId != null) where.cashierId = cashierId;
    if (status != null) where.status = status;

    const shifts = await prisma.shift.findMany({
        where,
        include: { cashier: { select: { username: true } } },
        orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
        take: pageSize + 1,
        skip: (page - 1) * pageSize,
    });
    const rows = shifts.slice(0, pageSize).map((s) => ({
        shiftId: s.id,
        cashierId: s.cashierId,
        cashierUsername: s.cashier?.username ?? null,
        status: s.status,
        openingCash: toMoney(s.openingCash),
        expected: optionalMoney(s.expectedCash),
        actual: optionalMoney(s.actualCash),
        variance: optionalMoney(s.variance),
        note: s.note,
        openedAt: s.openedAt,
        closedAt: s.closedAt,
    }));
    return { rows, page, pageSize, hasMore: shifts.length > pageSize };
}

async function listPendingShifts() {
    const shifts = await prisma.shift.findMany({
        where: { status: 'PENDING_APPROVAL' },
        include: { cashier: { select: { username: true } } },
        orderBy: [{ closedAt: 'asc' }, { id: 'asc' }],
    });
    return shifts.map((s) => ({
        shiftId: s.id,
        cashierId: s.cashierId,
        cashierUsername: s.cashier?.username ?? null,
        expected: optionalMoney(s.expectedCash),
        actual: optionalMoney(s.actualCash),
        variance: optionalMoney(s.variance),
        note: s.note,
        closedAt: s.closedAt,
    }));
}

async function approveShift(shiftId) {
    const updated = await prisma.shift.updateMany({
        where: { id: shiftId, status: 'PENDING_APPROVAL' },
        data: { status: 'CLOSED' },
    });
    if (updated.count > 0) return { shiftId, status: 'CLOSED' };

    const existing = await prisma.shift.findUnique({ where: { id: shiftId }, select: { id: true } });
    if (!existing) {
        throw Object.assign(new Error('Không tìm thấy ca.'), { status: 404 });
    }
    throw Object.assign(new Error('Ca này không ở trạng thái chờ duyệt.'), { status: 409 });
}

module.exports = { openShift, getCurrentShift, closeShift, listShiftHistory, listPendingShifts, approveShift };
