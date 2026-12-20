// src/modules/inventory/inventory.service.js
const prisma = require('../../config/prisma');
const { toMoney } = require('../../utils/money');

const sellableBatchCondition = `remaining_qty > 0 AND status='ACTIVE'
    AND (expiry_date IS NULL OR expiry_date > CURRENT_DATE)`;

const sellableBatchWhere = () => ({
    remainingQty: { gt: 0 },
    status: 'ACTIVE',
    OR: [{ expiryDate: null }, { expiryDate: { gt: new Date(new Date().toISOString().slice(0, 10)) } }],
});

async function importBatch({ productId, batchCode, importPrice, mfgDate, expDate, qty, userId }) {
    return prisma.$transaction(async (tx) => {
        const product = await tx.product.findFirst({
            where: { id: productId, isActive: true },
            select: { id: true },
        });
        if (!product) {
            throw Object.assign(new Error('Không tìm thấy sản phẩm đang kinh doanh.'), { status: 404 });
        }

        const batch = await tx.inventoryBatch.create({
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
            },
        });

        return { batchId: batch.id };
    });
}

module.exports = { importBatch, sellableBatchCondition, sellableBatchWhere };
