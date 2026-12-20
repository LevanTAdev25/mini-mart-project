const prisma = require('../../config/prisma');
const { toMoney } = require('../../utils/money');

const orderSummarySelect = {
    id: true,
    orderCode: true,
    createdAt: true,
    cashierId: true,
    shiftId: true,
    status: true,
    subtotal: true,
    discountTotal: true,
    total: true,
};

function startOfDayVn(dateStr) {
    return new Date(`${dateStr}T00:00:00+07:00`);
}

function nextDayVn(dateStr) {
    const d = startOfDayVn(dateStr);
    d.setUTCDate(d.getUTCDate() + 1);
    return d;
}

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
        total: toMoney(order.total),
    };
}

async function listOrders({ cashierId, from, to, page, pageSize }) {
    const where = {};
    if (cashierId != null) where.cashierId = cashierId;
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

module.exports = { listOrders, getOrderDetail };
