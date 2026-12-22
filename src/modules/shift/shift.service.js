// src/modules/shifts/shift.service.js
const prisma = require('../../config/prisma');
const { fromCents, maxCents, toCents, toMoney } = require('../../utils/money');

// Count cash collected from both COMPLETED and REFUNDED sales in this shift,
// then subtract cash refunds paid out from this shift so historical shifts never drift.
async function cashNetCentsForShift(db, shiftId) {
    const [cashInAgg, cashOutAgg] = await Promise.all([
        db.payment.aggregate({
            _sum: { amount: true },
            where: { method: 'CASH', order: { shiftId, status: { in: ['COMPLETED', 'REFUNDED'] } } },
        }),
        db.order.aggregate({
            _sum: { total: true },
            where: { status: 'REFUNDED', refundMethod: 'CASH', refundShiftId: shiftId },
        }),
    ]);
    const cashInCents = toCents(cashInAgg?._sum?.amount ?? '0.00');
    const cashOutCents = toCents(cashOutAgg?._sum?.total ?? '0.00');
    return cashInCents - cashOutCents;
}

const optionalMoney = (value) => (value == null ? null : toMoney(value));

async function getCurrentShift(cashierId) {
    const shift = await prisma.shift.findFirst({
        where: { cashierId, status: 'OPEN' },
        select: { id: true, openingCash: true, openedAt: true },
    });
    if (!shift) return null;

    const cashNetCents = await cashNetCentsForShift(prisma, shift.id);
    const expectedCash = fromCents(toCents(shift.openingCash) + cashNetCents);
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

async function finalizeShiftCloseTx(tx, { shiftId, openingCash, actualCash, note, closedBy = null }) {
    const pendingOrder = await tx.order.findFirst({
        where: { shiftId, status: 'PENDING_PAYMENT' },
        select: { id: true },
    });
    if (pendingOrder) {
        throw Object.assign(
            new Error('Ca này còn đơn hàng đang chờ thanh toán VietQR. Vui lòng hoàn tất hoặc hủy trước khi đóng ca.'),
            { status: 409 }
        );
    }

    const cashNetCents = await cashNetCentsForShift(tx, shiftId);
    const expectedCents = toCents(openingCash) + cashNetCents;
    const actualCents = toCents(actualCash);
    const varianceCents = actualCents - expectedCents;
    if (Math.abs(expectedCents) > maxCents || Math.abs(varianceCents) > maxCents) {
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

    const status = variance === 0 ? 'CLOSED' : 'PENDING_APPROVAL';
    await tx.shift.update({
        where: { id: shiftId },
        data: {
            actualCash: toMoney(actual),
            expectedCash: toMoney(expected),
            variance: toMoney(variance),
            note: note || null,
            status,
            closedAt: new Date(),
            ...(closedBy !== null ? { closedBy } : {}),
        },
    });
    return { expected, actual, variance, status };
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
        const { expected, actual, variance } = await finalizeShiftCloseTx(tx, {
            shiftId,
            openingCash: shift.opening_cash,
            actualCash,
            note,
        });
        return { expected, actual, variance };
    });
}

async function forceCloseShift({ shiftId, actorId, actualCash, note }) {
    return prisma.$transaction(async (tx) => {
        const [shift] = await tx.$queryRaw`
            SELECT id, opening_cash FROM shifts
            WHERE id = ${shiftId} AND status = 'OPEN'
            FOR UPDATE
        `;
        if (!shift) {
            const existing = await tx.shift.findUnique({ where: { id: shiftId }, select: { id: true } });
            if (!existing) throw Object.assign(new Error('Không tìm thấy ca.'), { status: 404 });
            throw Object.assign(new Error('Ca này không ở trạng thái đang mở.'), { status: 409 });
        }
        const result = await finalizeShiftCloseTx(tx, {
            shiftId,
            openingCash: shift.opening_cash,
            actualCash,
            note,
            closedBy: actorId,
        });
        return { shiftId, ...result, closedBy: actorId };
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
        closedBy: s.closedBy ?? null,
        approvedBy: s.approvedBy ?? null,
        approvedAt: s.approvedAt ?? null,
        approvalNote: s.approvalNote ?? null,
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

async function approveShift({ shiftId, approverId, note = null }) {
    return prisma.$transaction(async (tx) => {
        const existing = await tx.shift.findUnique({
            where: { id: shiftId },
            select: { id: true, cashierId: true, status: true },
        });
        if (!existing) {
            throw Object.assign(new Error('Không tìm thấy ca.'), { status: 404 });
        }
        if (existing.status !== 'PENDING_APPROVAL') {
            throw Object.assign(new Error('Ca này không ở trạng thái chờ duyệt.'), { status: 409 });
        }
        if (existing.cashierId === approverId) {
            throw Object.assign(new Error('Bạn không thể tự duyệt ca của chính mình.'), { status: 403 });
        }

        const approvedAt = new Date();
        const approvalNote = note || null;
        await tx.shift.update({
            where: { id: shiftId },
            data: { status: 'CLOSED', approvedBy: approverId, approvedAt, approvalNote },
        });
        return { shiftId, status: 'CLOSED', approvedBy: approverId, approvedAt, approvalNote };
    });
}

module.exports = {
    openShift,
    getCurrentShift,
    closeShift,
    forceCloseShift,
    listShiftHistory,
    listPendingShifts,
    approveShift,
};
