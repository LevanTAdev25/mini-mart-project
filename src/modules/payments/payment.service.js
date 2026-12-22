const { randomBytes } = require('node:crypto');
const prisma = require('../../config/prisma');
const { bumpCache } = require('../../config/cache');
const { checkoutPendingVietQR } = require('../pos/pos.service');
const { restoreOrderStockTx } = require('../orders/order.service');
const { toCents, toMoney } = require('../../utils/money');

function getVietQRConfig() {
    const rawPrefix = (process.env.VIETQR_CODE_PREFIX || 'MM').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const rawMinutes = Number.parseInt(process.env.VIETQR_EXPIRES_MINUTES || '15', 10);
    const expiresMinutes = Number.isInteger(rawMinutes) && rawMinutes >= 1 && rawMinutes <= 1440 ? rawMinutes : 15;
    return {
        bankId: (process.env.VIETQR_BANK_ID || '').trim(),
        accountNo: (process.env.VIETQR_ACCOUNT_NO || '').trim(),
        accountName: (process.env.VIETQR_ACCOUNT_NAME || '').trim(),
        template: (process.env.VIETQR_TEMPLATE || 'compact2').trim() || 'compact2',
        prefix: rawPrefix || 'MM',
        expiresMinutes,
    };
}

function requireVietQRConfig() {
    const cfg = getVietQRConfig();
    if (!cfg.bankId || !cfg.accountNo) {
        throw Object.assign(new Error('Chưa cấu hình tài khoản ngân hàng VietQR.'), { status: 503 });
    }
    return cfg;
}

function buildVietQRUrl({ bankId, accountNo, accountName, template, amount, paymentCode }) {
    const enc = encodeURIComponent;
    const amountInt = String(Math.round(toCents(amount) / 100));
    const base = `https://img.vietqr.io/image/${enc(bankId)}-${enc(accountNo)}-${enc(template)}.png`;
    const params = `?amount=${amountInt}&addInfo=${enc(paymentCode)}`;
    return accountName ? `${base}${params}&accountName=${enc(accountName)}` : `${base}${params}`;
}

function extractPaymentCode(content, prefix) {
    if (!content) return null;
    const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?<![A-Z0-9])(${escapedPrefix}[0-9A-F]{10})(?![A-Z0-9])`, 'i');
    const match = String(content).match(regex);
    return match ? match[1].toUpperCase() : null;
}

async function createVietQRPayment({
    cashierId,
    actorRole = 'CASHIER',
    shiftId,
    items,
    payments,
    discountAmount = 0,
    discountReason = null,
    idempotencyKey,
}) {
    const cfg = requireVietQRConfig();
    const bankPayments = payments.filter((p) => p.method === 'BANK');
    if (bankPayments.length !== 1) {
        throw Object.assign(new Error('Thanh toán VietQR yêu cầu đúng một khoản chuyển khoản BANK.'), { status: 400 });
    }
    const bankCents = toCents(bankPayments[0].amount);
    if (bankCents <= 0 || bankCents % 100 !== 0) {
        throw Object.assign(new Error('Số tiền chuyển khoản VietQR phải là số nguyên dương VND.'), { status: 400 });
    }

    const paymentCode = cfg.prefix + randomBytes(5).toString('hex').toUpperCase();
    const expiresAt = new Date(Date.now() + cfg.expiresMinutes * 60 * 1000);
    const result = await checkoutPendingVietQR({
        cashierId,
        actorRole,
        shiftId,
        items,
        payments,
        discountAmount,
        discountReason,
        idempotencyKey,
        paymentCode,
        expiresAt,
    });

    const qrUrl = buildVietQRUrl({
        bankId: cfg.bankId,
        accountNo: cfg.accountNo,
        accountName: cfg.accountName,
        template: cfg.template,
        amount: result.bankAmount,
        paymentCode: result.paymentCode,
    });

    return {
        ...result,
        qrUrl,
        bankInfo: {
            bankId: cfg.bankId,
            accountNo: cfg.accountNo,
            accountName: cfg.accountName || null,
            template: cfg.template,
        },
    };
}

async function getVietQRPaymentStatus({ orderId, cashierId }) {
    const where = { id: BigInt(orderId) };
    if (cashierId != null) where.cashierId = cashierId;

    const order = await prisma.order.findFirst({
        where,
        select: {
            id: true,
            orderCode: true,
            status: true,
            total: true,
            payments: {
                where: { method: 'BANK', paymentCode: { not: null } },
                select: {
                    amount: true,
                    status: true,
                    paymentCode: true,
                    providerTxId: true,
                    expiresAt: true,
                    paidAt: true,
                },
                take: 1,
            },
        },
    });
    if (!order || order.payments.length === 0) return null;

    const bank = order.payments[0];
    const cfg = getVietQRConfig();
    const qrUrl = cfg.bankId && cfg.accountNo
        ? buildVietQRUrl({
            bankId: cfg.bankId,
            accountNo: cfg.accountNo,
            accountName: cfg.accountName,
            template: cfg.template,
            amount: bank.amount,
            paymentCode: bank.paymentCode,
        })
        : null;
    const isExpired = order.status === 'PENDING_PAYMENT'
        && bank.expiresAt != null
        && new Date(bank.expiresAt).getTime() <= Date.now();

    return {
        orderId: order.id.toString(),
        orderCode: order.orderCode,
        status: order.status,
        paymentStatus: bank.status,
        total: toMoney(order.total),
        bankAmount: toMoney(bank.amount),
        paymentCode: bank.paymentCode,
        qrUrl,
        expiresAt: bank.expiresAt,
        paidAt: bank.paidAt,
        providerTxId: bank.providerTxId,
        isExpired,
    };
}

async function cancelPendingOrderInTx(tx, { orderId, cashierId, userId, note }) {
    const id = BigInt(orderId);
    const [order] = await tx.$queryRaw`
        SELECT id, cashier_id, status FROM orders WHERE id = ${id} FOR UPDATE
    `;
    if (!order || (cashierId != null && order.cashier_id !== cashierId)) {
        throw Object.assign(new Error('Không tìm thấy hóa đơn chờ thanh toán.'), { status: 404 });
    }
    const bank = await tx.payment.findFirst({
        where: { orderId: id, method: 'BANK', paymentCode: { not: null } },
        select: { id: true },
    });
    if (!bank) {
        throw Object.assign(new Error('Không tìm thấy hóa đơn chờ thanh toán.'), { status: 404 });
    }
    if (order.status !== 'PENDING_PAYMENT') {
        throw Object.assign(new Error('Chỉ có thể hủy đơn hàng đang chờ thanh toán.'), { status: 409 });
    }

    const restoredMovements = await restoreOrderStockTx(tx, {
        orderId: id,
        referenceType: 'ORDER_CANCEL',
        note: note || 'Hủy đơn chờ thanh toán VietQR',
        userId,
    });
    await tx.order.update({ where: { id }, data: { status: 'CANCELLED' } });
    await tx.payment.updateMany({ where: { orderId: id }, data: { status: 'CANCELLED' } });

    return { orderId: String(order.id), status: 'CANCELLED', restoredMovements };
}

async function cancelVietQRPayment({ orderId, userId, cashierId, note }) {
    const result = await prisma.$transaction((tx) =>
        cancelPendingOrderInTx(tx, { orderId, cashierId, userId, note })
    );
    await bumpCache('inventory');
    return result;
}

async function confirmVietQRPaymentManual({ orderId, userId, referenceCode }) {
    const id = BigInt(orderId);
    let result;
    try {
        result = await prisma.$transaction(async (tx) => {
            const [order] = await tx.$queryRaw`
                SELECT id, order_code, status FROM orders WHERE id = ${id} FOR UPDATE
            `;
            if (!order) {
                throw Object.assign(new Error('Không tìm thấy hóa đơn chờ thanh toán.'), { status: 404 });
            }
            const bank = await tx.payment.findFirst({
                where: { orderId: id, method: 'BANK', paymentCode: { not: null } },
                select: { id: true },
            });
            if (!bank) {
                throw Object.assign(new Error('Không tìm thấy hóa đơn chờ thanh toán.'), { status: 404 });
            }
            if (order.status !== 'PENDING_PAYMENT') {
                throw Object.assign(new Error('Đơn hàng không ở trạng thái chờ thanh toán.'), { status: 409 });
            }

            const paidAt = new Date();
            const providerTxId = referenceCode ? `manual:${referenceCode}` : `manual:${userId}:${id.toString()}`;
            await tx.order.update({ where: { id }, data: { status: 'COMPLETED' } });
            await tx.payment.updateMany({ where: { orderId: id }, data: { status: 'PAID', paidAt } });
            await tx.payment.update({ where: { id: bank.id }, data: { providerTxId } });

            return {
                orderId: String(order.id),
                orderCode: order.order_code,
                status: 'COMPLETED',
                paidAt,
                providerTxId,
            };
        });
    } catch (e) {
        if (e?.code === 'P2002') {
            throw Object.assign(new Error('Mã tham chiếu giao dịch đã được sử dụng.'), { status: 409 });
        }
        throw e;
    }
    await bumpCache('reports');
    return result;
}

async function handleSepayWebhook(payload) {
    if (payload.transferType !== 'in') {
        return { success: true, ignored: true, reason: 'not_incoming' };
    }
    const cfg = getVietQRConfig();
    if (cfg.accountNo && payload.accountNumber && payload.accountNumber.trim() !== cfg.accountNo.trim()) {
        return { success: true, ignored: true, reason: 'account_mismatch' };
    }
    const paymentCode = extractPaymentCode(payload.content || '', cfg.prefix);
    if (!paymentCode) {
        return { success: true, ignored: true, reason: 'no_payment_code' };
    }

    const providerTxId = `sepay:${String(payload.id)}`;
    let completed = false;
    let result;
    try {
        result = await prisma.$transaction(async (tx) => {
            const existingTx = await tx.payment.findUnique({
                where: { providerTxId },
                select: { id: true },
            });
            if (existingTx) {
                return { success: true, ignored: true, reason: 'duplicate_transaction' };
            }

            const bank = await tx.payment.findUnique({
                where: { paymentCode },
                select: { id: true, orderId: true, amount: true, status: true },
            });
            if (!bank) {
                return { success: true, ignored: true, reason: 'order_not_found' };
            }

            const [order] = await tx.$queryRaw`
                SELECT id, order_code, status FROM orders WHERE id = ${bank.orderId} FOR UPDATE
            `;
            if (!order) {
                return { success: true, ignored: true, reason: 'order_not_found' };
            }
            if (order.status === 'COMPLETED' || bank.status === 'PAID') {
                return { success: true, ignored: true, reason: 'already_paid' };
            }
            if (order.status !== 'PENDING_PAYMENT') {
                console.warn('VietQR webhook received for non-pending order', {
                    orderId: String(order.id),
                    status: order.status,
                    providerTxId,
                    transferAmount: payload.transferAmount,
                });
                return {
                    success: true,
                    ignored: true,
                    reason: order.status === 'CANCELLED' ? 'order_cancelled' : 'order_not_pending',
                };
            }
            if (toCents(payload.transferAmount) !== toCents(bank.amount)) {
                console.warn('VietQR webhook amount mismatch', {
                    orderId: String(order.id),
                    expected: toMoney(bank.amount),
                    received: payload.transferAmount,
                    providerTxId,
                });
                return { success: true, ignored: true, reason: 'amount_mismatch' };
            }

            const paidAt = new Date();
            await tx.order.update({ where: { id: order.id }, data: { status: 'COMPLETED' } });
            await tx.payment.updateMany({ where: { orderId: order.id }, data: { status: 'PAID', paidAt } });
            await tx.payment.update({ where: { id: bank.id }, data: { providerTxId } });
            completed = true;
            return {
                success: true,
                orderId: String(order.id),
                orderCode: order.order_code,
                status: 'COMPLETED',
                paidAt,
                providerTxId,
            };
        });
    } catch (e) {
        if (e?.code === 'P2002') {
            return { success: true, ignored: true, reason: 'duplicate_transaction' };
        }
        throw e;
    }

    if (completed) await bumpCache('reports');
    return result;
}

async function expireOverdueVietQROrders() {
    const overdue = await prisma.payment.findMany({
        where: {
            method: 'BANK',
            status: 'PENDING',
            expiresAt: { not: null, lte: new Date() },
            order: { status: 'PENDING_PAYMENT' },
        },
        select: { orderId: true },
        take: 100,
    });

    let cancelled = 0;
    for (const { orderId } of overdue) {
        try {
            await prisma.$transaction((tx) =>
                cancelPendingOrderInTx(tx, {
                    orderId,
                    cashierId: null,
                    userId: null,
                    note: 'Tự động hủy đơn VietQR quá hạn',
                })
            );
            cancelled += 1;
        } catch (err) {
            // Webhook or manual cancel won the race between findMany and FOR UPDATE.
            if (err?.status !== 404 && err?.status !== 409) throw err;
        }
    }
    if (cancelled > 0) await bumpCache('inventory');
    return cancelled;
}

module.exports = {
    getVietQRConfig,
    buildVietQRUrl,
    extractPaymentCode,
    createVietQRPayment,
    getVietQRPaymentStatus,
    cancelVietQRPayment,
    confirmVietQRPaymentManual,
    handleSepayWebhook,
    expireOverdueVietQROrders,
};
