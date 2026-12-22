// src/modules/inventory/inventory.service.js
const prisma = require('../../config/prisma');
const { cached, bumpCache } = require('../../config/cache');
const { toMoney } = require('../../utils/money');
const { todayVnString, todayVnDate, startOfDayVn, nextDayVn } = require('../../utils/date');

const sellableBatchCondition = `remaining_qty > 0 AND status='ACTIVE'
    AND (expiry_date IS NULL OR expiry_date > (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)`;

const sellableBatchWhere = () => ({
    remainingQty: { gt: 0 },
    status: 'ACTIVE',
    OR: [{ expiryDate: null }, { expiryDate: { gt: todayVnDate() } }],
});

async function importBatch({ productId, batchCode, importPrice, mfgDate, expDate, qty, userId }) {
    if (expDate && expDate <= todayVnString()) {
        throw Object.assign(new Error('Hạn sử dụng của lô nhập phải lớn hơn ngày hiện tại.'), { status: 400 });
    }
    const result = await prisma.$transaction(async (tx) => {
        const product = await tx.product.findFirst({
            where: { id: productId, isActive: true },
            select: { id: true },
        });
        if (!product) {
            throw Object.assign(new Error('Không tìm thấy sản phẩm đang kinh doanh.'), { status: 404 });
        }

        let batch;
        try {
            batch = await tx.inventoryBatch.create({
                data: {
                    batchCode,
                    productId,
                    importPrice: toMoney(importPrice),
                    manufacturingDate: mfgDate ? new Date(mfgDate) : null,
                    expiryDate: expDate ? new Date(expDate) : null,
                    initialQty: qty,
                    remainingQty: qty,
                },
                select: { id: true },
            });
        } catch (error) {
            if (error?.code === 'P2002') {
                throw Object.assign(new Error('Mã lô đã tồn tại cho sản phẩm này.'), { status: 409 });
            }
            throw error;
        }

        await tx.stockMovement.create({
            data: {
                productId,
                batchId: batch.id,
                type: 'IMPORT',
                qtyChange: qty,
                beforeQty: 0,
                afterQty: qty,
                referenceType: 'BATCH',
                referenceId: BigInt(batch.id),
                createdBy: userId,
                unitCost: toMoney(importPrice),
            },
        });

        return { batchId: batch.id };
    });
    await bumpCache('inventory', 'reports');
    return result;
}

async function listBatches({ productId, status, expiringInDays, page, pageSize }) {
    const where = {};
    if (productId !== undefined) where.productId = productId;
    if (status !== undefined) where.status = status;
    if (expiringInDays !== undefined) {
        const today = todayVnDate();
        const limit = new Date(today);
        limit.setUTCDate(limit.getUTCDate() + expiringInDays);
        where.expiryDate = { not: null, gt: today, lte: limit };
        if (where.status === undefined) where.status = 'ACTIVE';
    }

    const batches = await prisma.inventoryBatch.findMany({
        where,
        include: { product: { select: { sku: true, name: true, baseUnit: true } } },
        orderBy: [{ expiryDate: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize + 1,
    });

    const rows = batches.slice(0, pageSize).map((b) => ({
        id: b.id,
        batchCode: b.batchCode,
        productId: b.productId,
        productSku: b.product?.sku ?? null,
        productName: b.product?.name ?? null,
        baseUnit: b.product?.baseUnit ?? null,
        importPrice: toMoney(b.importPrice),
        manufacturingDate: b.manufacturingDate,
        expiryDate: b.expiryDate,
        initialQty: b.initialQty,
        remainingQty: b.remainingQty,
        status: b.status,
        createdAt: b.createdAt,
    }));
    return { rows, page, pageSize, hasMore: batches.length > pageSize };
}

async function listLowStock() {
    return cached('inventory', 'low-stock', 60, () => prisma.$queryRaw`
        SELECT p.id, p.sku, p.name,
               p.base_unit AS "base_unit",
               p.min_stock_threshold AS "min_stock_threshold",
               COALESCE(SUM(b.remaining_qty), 0)::int AS "available_base_qty"
        FROM products p
        LEFT JOIN inventory_batches b
          ON b.product_id = p.id
         AND b.remaining_qty > 0
         AND b.status = 'ACTIVE'
         AND (b.expiry_date IS NULL OR b.expiry_date > (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
        WHERE p.is_active = true
        GROUP BY p.id, p.sku, p.name, p.base_unit, p.min_stock_threshold
        HAVING COALESCE(SUM(b.remaining_qty), 0) <= p.min_stock_threshold
        ORDER BY p.id ASC
    `);
}

async function adjustBatch({ batchId, type, qtyChange, note, userId }) {
    const result = await prisma.$transaction(async (tx) => {
        const [batch] = await tx.$queryRaw`
            SELECT id, product_id, remaining_qty, import_price, status, expiry_date
            FROM inventory_batches
            WHERE id = ${batchId}
            FOR UPDATE
        `;
        if (!batch) {
            throw Object.assign(new Error('Không tìm thấy lô hàng.'), { status: 404 });
        }
        if (qtyChange > 0 && (batch.status === 'EXPIRED'
            || (batch.expiry_date != null && new Date(batch.expiry_date) <= todayVnDate()))) {
            throw Object.assign(new Error('Không thể tăng tồn kho cho lô đã hết hạn.'), { status: 400 });
        }

        const beforeQty = batch.remaining_qty;
        const afterQty = beforeQty + qtyChange;
        if (afterQty < 0) {
            throw Object.assign(new Error('Số lượng tồn kho sau điều chỉnh không thể âm.'), { status: 400 });
        }
        if (afterQty > 2147483647) {
            throw Object.assign(new Error('Số lượng tồn kho sau điều chỉnh vượt giới hạn cho phép.'), { status: 400 });
        }

        const nextStatus = type === 'EXPIRED_WRITEOFF' && afterQty === 0 ? 'EXPIRED' : batch.status;
        await tx.inventoryBatch.update({
            where: { id: batchId },
            data: { remainingQty: afterQty, status: nextStatus },
        });
        await tx.stockMovement.create({
            data: {
                productId: batch.product_id,
                batchId,
                type,
                qtyChange,
                beforeQty,
                afterQty,
                referenceType: 'ADJUSTMENT',
                note: note || null,
                createdBy: userId,
                unitCost: batch.import_price,
            },
        });

        return { batchId, beforeQty, afterQty, status: nextStatus };
    });
    await bumpCache('inventory', 'reports');
    return result;
}

async function listMovements({ productId, batchId, type, from, to, page, pageSize }) {
    const where = {};
    if (productId !== undefined) where.productId = productId;
    if (batchId !== undefined) where.batchId = batchId;
    if (type !== undefined) where.type = type;
    if (from || to) {
        where.createdAt = {};
        if (from) where.createdAt.gte = startOfDayVn(from);
        if (to) where.createdAt.lt = nextDayVn(to);
    }

    const movements = await prisma.stockMovement.findMany({
        where,
        include: {
            product: { select: { sku: true, name: true } },
            batch: { select: { batchCode: true } },
            creator: { select: { username: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize + 1,
    });

    const rows = movements.slice(0, pageSize).map((m) => ({
        id: String(m.id),
        productId: m.productId,
        productSku: m.product?.sku ?? null,
        productName: m.product?.name ?? null,
        batchId: m.batchId,
        batchCode: m.batch?.batchCode ?? null,
        type: m.type,
        qtyChange: m.qtyChange,
        beforeQty: m.beforeQty,
        afterQty: m.afterQty,
        referenceType: m.referenceType,
        referenceId: m.referenceId == null ? null : String(m.referenceId),
        unitCost: m.unitCost == null ? null : toMoney(m.unitCost),
        note: m.note,
        createdBy: m.createdBy,
        createdByUsername: m.creator?.username ?? null,
        createdAt: m.createdAt,
    }));
    return { rows, page, pageSize, hasMore: movements.length > pageSize };
}

module.exports = {
    importBatch,
    listBatches,
    listLowStock,
    adjustBatch,
    listMovements,
    sellableBatchCondition,
    sellableBatchWhere,
};
