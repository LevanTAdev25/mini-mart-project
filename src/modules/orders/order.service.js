const prisma = require('../../config/prisma');
const { bumpCache } = require('../../config/cache');
const { toMoney } = require('../../utils/money');
const { startOfDayVn, nextDayVn } = require('../../utils/date');

const orderSummarySelect = {
    id: true,
    orderCode: true,
    createdAt: true,
    cashierId: true,
    shiftId: true,
    status: true,
    subtotal: true,
    discountTotal: true,
    discountReason: true,
    total: true,
    refundMethod: true,
    refundShiftId: true,
    refundedBy: true,
    refundedAt: true,
};

function formatSummary(order) {
    return {
        orderId: order.id.toString(),
        orderCode: order.orderCode,
        createdAt: order.createdAt,
        cashierId: order.cashierId,
        shiftId: order.shiftId,
        status: order.status,
        subtotal: toMoney(order.subtotal),
        discountTotal: toMoney(order.discountTotal),
        discountReason: order.discountReason ?? null,
        total: toMoney(order.total),
        refundMethod: order.refundMethod ?? null,
        refundShiftId: order.refundShiftId ?? null,
        refundedBy: order.refundedBy ?? null,
        refundedAt: order.refundedAt ?? null,
    };
}

async function listOrders({ cashierId, shiftId, status, from, to, page, pageSize }) {
    const where = {};
    if (cashierId != null) where.cashierId = cashierId;
    if (shiftId != null) where.shiftId = shiftId;
    if (status != null) where.status = status;
    if (from || to) {
        where.createdAt = {};
        if (from) where.createdAt.gte = startOfDayVn(from);
        if (to) where.createdAt.lt = nextDayVn(to);
    }

    const rows = await prisma.order.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize + 1,
        select: orderSummarySelect,
    });

    return {
        rows: rows.slice(0, pageSize).map(formatSummary),
        page,
        pageSize,
        hasMore: rows.length > pageSize,
    };
}

async function getOrderDetail({ cashierId, orderId }) {
    const where = { id: BigInt(orderId) };
    if (cashierId != null) where.cashierId = cashierId;

    const order = await prisma.order.findFirst({
        where,
        select: {
            ...orderSummarySelect,
            items: {
                orderBy: { id: 'asc' },
                select: {
                    productId: true,
                    unitId: true,
                    qty: true,
                    baseQty: true,
                    unitPrice: true,
                    lineTotal: true,
                    product: { select: { name: true } },
                    unit: { select: { unitName: true } },
                },
            },
            payments: {
                orderBy: { id: 'asc' },
                select: { method: true, amount: true },
            },
        },
    });
    if (!order) return null;

    return {
        ...formatSummary(order),
        items: order.items.map((item) => ({
            productId: item.productId,
            productName: item.product?.name ?? null,
            unitId: item.unitId,
            unitName: item.unit?.unitName ?? null,
            qty: item.qty,
            baseQty: item.baseQty,
            unitPrice: toMoney(item.unitPrice),
            lineTotal: toMoney(item.lineTotal),
        })),
        payments: order.payments.map((payment) => ({
            method: payment.method,
            amount: toMoney(payment.amount),
        })),
    };
}

async function restoreOrderStockTx(tx, { orderId, referenceType, note, userId }) {
    const saleMovements = await tx.stockMovement.findMany({
        where: { referenceType: 'ORDER', referenceId: orderId, type: 'SALE' },
        orderBy: { id: 'asc' },
        select: { productId: true, batchId: true, qtyChange: true, unitCost: true },
    });
    const restorable = saleMovements.filter((m) => m.batchId != null);
    const batchIds = [...new Set(restorable.map((m) => m.batchId))].sort((a, b) => a - b);

    const remainingMap = new Map();
    if (batchIds.length > 0) {
        const locked = await tx.$queryRaw`
            SELECT id, remaining_qty FROM inventory_batches
            WHERE id = ANY(${batchIds}::int[])
            ORDER BY id
            FOR UPDATE
        `;
        for (const b of locked) remainingMap.set(b.id, b.remaining_qty);
    }

    const returnMovements = [];
    for (const m of restorable) {
        const restoreQty = Math.abs(m.qtyChange);
        const beforeQty = remainingMap.get(m.batchId);
        if (beforeQty === undefined) continue;
        const afterQty = beforeQty + restoreQty;
        remainingMap.set(m.batchId, afterQty);
        returnMovements.push({
            productId: m.productId,
            batchId: m.batchId,
            type: 'RETURN',
            qtyChange: restoreQty,
            beforeQty,
            afterQty,
            referenceType,
            referenceId: orderId,
            unitCost: m.unitCost,
            note: note || null,
            createdBy: userId ?? null,
        });
    }

    // Preserve batch status (e.g., EXPIRED) so returned expired stock is never resold.
    for (const batchId of batchIds) {
        if (remainingMap.has(batchId)) {
            await tx.inventoryBatch.update({
                where: { id: batchId },
                data: { remainingQty: remainingMap.get(batchId) },
            });
        }
    }
    if (returnMovements.length > 0) {
        await tx.stockMovement.createMany({ data: returnMovements });
    }
    return returnMovements.length;
}

async function returnOrder({ orderId, userId, refundMethod, refundShiftId = null, note }) {
    const id = BigInt(orderId);
    const effectiveShiftId = refundMethod === 'CASH' ? refundShiftId : null;
    const result = await prisma.$transaction(async (tx) => {
        if (refundMethod === 'CASH') {
            const shifts = await tx.$queryRaw`
                SELECT id FROM shifts
                WHERE id = ${refundShiftId} AND cashier_id = ${userId} AND status = 'OPEN'
                FOR UPDATE
            `;
            if (shifts.length === 0) {
                throw Object.assign(
                    new Error('Ca hoàn tiền không mở hoặc không thuộc tài khoản của bạn.'),
                    { status: 400 }
                );
            }
        }

        const [order] = await tx.$queryRaw`
            SELECT id, status FROM orders WHERE id = ${id} FOR UPDATE
        `;
        if (!order) {
            throw Object.assign(new Error('Không tìm thấy hóa đơn.'), { status: 404 });
        }
        if (order.status !== 'COMPLETED') {
            throw Object.assign(new Error('Hóa đơn này đã được hoàn trả hoặc không thể hoàn.'), { status: 409 });
        }

        const restoredMovements = await restoreOrderStockTx(tx, {
            orderId: id,
            referenceType: 'ORDER_RETURN',
            note,
            userId,
        });

        await tx.order.update({
            where: { id },
            data: {
                status: 'REFUNDED',
                refundMethod,
                refundShiftId: effectiveShiftId,
                refundedBy: userId,
                refundedAt: new Date(),
            },
        });
        return {
            orderId: String(order.id),
            status: 'REFUNDED',
            refundMethod,
            refundShiftId: effectiveShiftId,
            restoredMovements,
        };
    });
    await bumpCache('inventory', 'reports');
    return result;
}

module.exports = { listOrders, getOrderDetail, returnOrder, restoreOrderStockTx };
