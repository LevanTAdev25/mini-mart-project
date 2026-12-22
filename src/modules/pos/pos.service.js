const { createHash, randomBytes } = require('node:crypto');
const prisma = require('../../config/prisma');
const { bumpCache } = require('../../config/cache');
const { allocateFEFO } = require('../../utils/fefo');
const { fromCents, maxCents, toCents, toMoney } = require('../../utils/money');

function getCashierMaxDiscountPercent() {
    const raw = process.env.CASHIER_MAX_DISCOUNT_PERCENT;
    if (raw === undefined || raw === '') return 0;
    const pct = Number.parseInt(raw, 10);
    return Number.isInteger(pct) && pct >= 0 && pct <= 100 ? pct : 0;
}

async function executeCheckout({
    cashierId,
    actorRole = 'CASHIER',
    shiftId,
    items,
    payments = [],
    discountAmount = 0,
    discountReason = null,
    idempotencyKey,
    vietqr = null,
}) {
    const discountCents = toCents(discountAmount);
    const trimmedReason = discountCents > 0 ? (discountReason ? discountReason.trim() : '') : null;
    let created = false;
    const result = await prisma.$transaction(async (tx) => {
        let fingerprint = null;
        if (idempotencyKey) {
            const fpPayload = vietqr
                ? {
                    mode: 'VIETQR',
                    shiftId,
                    items,
                    payments,
                    discountAmount,
                    ...(discountCents > 0 ? { discountReason: trimmedReason } : {}),
                }
                : (discountCents > 0
                    ? { shiftId, items, payments, discountAmount, discountReason: trimmedReason }
                    : { shiftId, items, payments });
            fingerprint = createHash('sha256')
                .update(JSON.stringify(fpPayload))
                .digest('hex');

            // Check for a completed sale after any concurrent request with this key commits.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${cashierId}::int, hashtext(${idempotencyKey}))`;
            const order = await tx.order.findFirst({
                where: { cashierId, idempotencyKey },
                select: vietqr
                    ? {
                        id: true,
                        orderCode: true,
                        status: true,
                        total: true,
                        checkoutFingerprint: true,
                        payments: {
                            where: { method: 'BANK' },
                            select: { amount: true, paymentCode: true, expiresAt: true },
                            take: 1,
                        },
                    }
                    : { id: true, orderCode: true, total: true, checkoutFingerprint: true },
            });
            if (order) {
                if (order.checkoutFingerprint !== fingerprint) {
                    throw Object.assign(new Error('Idempotency-Key đã được dùng cho dữ liệu thanh toán khác.'), { status: 409 });
                }
                if (vietqr) {
                    const bankPayment = order.payments?.[0];
                    return {
                        orderId: String(order.id),
                        orderCode: order.orderCode,
                        status: order.status,
                        total: Number(order.total),
                        bankAmount: Number(bankPayment.amount),
                        paymentCode: bankPayment.paymentCode,
                        expiresAt: bankPayment.expiresAt,
                    };
                }
                return { orderId: String(order.id), orderCode: order.orderCode, total: Number(order.total) };
            }
        }

        const shifts = await tx.$queryRaw`
            SELECT id FROM shifts
            WHERE id = ${shiftId} AND cashier_id = ${cashierId} AND status = 'OPEN'
            FOR UPDATE
        `;
        if (shifts.length === 0) {
            throw Object.assign(new Error('Ca này không mở hoặc không thuộc tài khoản của bạn.'), { status: 400 });
        }

        const units = await tx.productUnit.findMany({
            where: {
                id: { in: items.map((item) => item.unit_id) },
                product: { isActive: true },
            },
            select: { id: true, productId: true, conversionRate: true, price: true },
        });
        const unitMap = new Map(units.map((unit) => [unit.id, unit]));
        let subtotalCents = 0;
        const lines = items.map((item) => {
            const unit = unitMap.get(item.unit_id);
            if (!unit) {
                throw Object.assign(new Error(`Không tìm thấy đơn vị bán có mã ${item.unit_id}.`), { status: 404 });
            }
            const baseQty = item.qty * unit.conversionRate;
            if (baseQty < 1 || baseQty > 2147483647) {
                throw Object.assign(new Error('Số lượng quy đổi sang đơn vị cơ sở vượt giới hạn cho phép.'), { status: 400 });
            }
            const lineCents = toCents(unit.price) * item.qty;
            subtotalCents += lineCents;
            if (subtotalCents > maxCents) {
                throw Object.assign(new Error('Tổng tiền đơn hàng vượt giới hạn cho phép.'), { status: 400 });
            }
            return { unit, qty: item.qty, baseQty, lineCents };
        });

        if (discountCents > subtotalCents) {
            throw Object.assign(new Error('Số tiền giảm giá không được lớn hơn tổng tiền hàng.'), { status: 400 });
        }
        if (discountCents > 0) {
            if (actorRole === 'CASHIER') {
                const maxPct = getCashierMaxDiscountPercent();
                if (BigInt(discountCents) * 100n > BigInt(subtotalCents) * BigInt(maxPct)) {
                    throw Object.assign(new Error('Thu ngân không được giảm giá vượt mức cho phép.'), { status: 403 });
                }
            }
            if (!trimmedReason) {
                throw Object.assign(new Error('Vui lòng nhập lý do giảm giá.'), { status: 400 });
            }
        }
        const totalCents = subtotalCents - discountCents;
        const paymentCents = payments.reduce((sum, payment) => sum + toCents(payment.amount), 0);
        if (totalCents === 0) {
            if (payments.length > 0) {
                throw Object.assign(new Error('Đơn hàng 0 đồng không cần khoản thanh toán.'), { status: 400 });
            }
        } else if (payments.length === 0 || paymentCents !== totalCents) {
            throw Object.assign(new Error('Tổng số tiền thanh toán phải bằng tổng tiền đơn hàng.'), { status: 400 });
        }

        // Acquire locks in the same order across checkouts, regardless of cart order.
        const productIds = lines.map(({ unit }) => unit.productId);
        const batches = await tx.$queryRaw`
            SELECT id, product_id, remaining_qty, import_price, expiry_date
            FROM inventory_batches
            WHERE product_id = ANY(${productIds}::int[])
              AND remaining_qty > 0 AND status = 'ACTIVE'
              AND (expiry_date IS NULL OR expiry_date > (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
            ORDER BY product_id, expiry_date ASC NULLS LAST, id
            FOR UPDATE
        `;
        const batchesByProduct = new Map();
        for (const batch of batches) {
            if (!batchesByProduct.has(batch.product_id)) batchesByProduct.set(batch.product_id, []);
            batchesByProduct.get(batch.product_id).push(batch);
        }
        const batchesById = new Map(batches.map((batch) => [batch.id, batch]));
        const movements = [];
        for (const { unit, baseQty } of lines) {
            const { allocations } = allocateFEFO(batchesByProduct.get(unit.productId) || [], baseQty);
            for (const { batch_id, take } of allocations) {
                const batch = batchesById.get(batch_id);
                const before = batch.remaining_qty;
                batch.remaining_qty -= take;
                movements.push({ batch, take, before, after: batch.remaining_qty });
            }
        }

        const total = fromCents(totalCents);
        const orderCode = 'ORD' + randomBytes(12).toString('hex');
        const bankPayment = vietqr ? payments.find((p) => p.method === 'BANK') : null;
        const orderData = {
            orderCode,
            cashierId,
            shiftId,
            subtotal: toMoney(fromCents(subtotalCents)),
            discountTotal: toMoney(fromCents(discountCents)),
            discountReason: trimmedReason,
            total: toMoney(total),
            idempotencyKey: idempotencyKey ?? null,
            checkoutFingerprint: fingerprint,
            items: {
                create: lines.map(({ unit, qty, baseQty, lineCents }) => ({
                    productId: unit.productId,
                    unitId: unit.id,
                    qty,
                    unitPrice: unit.price,
                    baseQty,
                    lineTotal: toMoney(fromCents(lineCents)),
                })),
            },
            payments: {
                create: payments.map(({ method, amount }) => (vietqr
                    ? {
                        method,
                        amount: toMoney(amount),
                        status: 'PENDING',
                        ...(method === 'BANK'
                            ? { paymentCode: vietqr.paymentCode, expiresAt: vietqr.expiresAt }
                            : {}),
                    }
                    : {
                        method,
                        amount: toMoney(amount),
                    })),
            },
        };
        if (vietqr) orderData.status = 'PENDING_PAYMENT';

        const order = await tx.order.create({
            data: orderData,
            select: { id: true },
        });
        created = true;

        for (const { batch, after } of movements) {
            await tx.inventoryBatch.update({
                where: { id: batch.id },
                data: { remainingQty: after },
            });
        }
        await tx.stockMovement.createMany({
            data: movements.map(({ batch, take, before, after }) => ({
                productId: batch.product_id,
                batchId: batch.id,
                type: 'SALE',
                qtyChange: -take,
                beforeQty: before,
                afterQty: after,
                referenceType: 'ORDER',
                referenceId: order.id,
                createdBy: cashierId,
                unitCost: batch.import_price,
            })),
        });

        if (vietqr) {
            return {
                orderId: String(order.id),
                orderCode,
                status: 'PENDING_PAYMENT',
                total,
                bankAmount: fromCents(toCents(bankPayment.amount)),
                paymentCode: vietqr.paymentCode,
                expiresAt: vietqr.expiresAt,
            };
        }
        return { orderId: String(order.id), orderCode, total };
    });
    if (created) {
        if (vietqr) await bumpCache('inventory');
        else await bumpCache('inventory', 'reports');
    }
    return result;
}

function checkout(params) {
    return executeCheckout({ ...params, vietqr: null });
}

function checkoutPendingVietQR({ paymentCode, expiresAt, ...params }) {
    return executeCheckout({ ...params, vietqr: { paymentCode, expiresAt } });
}

module.exports = { checkout, checkoutPendingVietQR };
