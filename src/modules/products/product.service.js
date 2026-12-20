const prisma = require('../../config/prisma');
const { sellableBatchWhere } = require('../inventory/inventory.service');
const { toMoney } = require('../../utils/money');

const formatUnit = (unit) => ({
    id: unit.id,
    unit_name: unit.unitName,
    conversion_rate: unit.conversionRate,
    barcode: unit.barcode,
    price: toMoney(unit.price),
});

const sumAvailableQty = (batches) => batches.reduce((sum, batch) => sum + batch.remainingQty, 0);

function isCatalogConflict(error) {
    if (error?.code !== 'P2002') return false;
    const target = error.meta?.target;
    const fields = Array.isArray(target) ? target : [String(target ?? '')];
    return fields.some((f) => ['sku', 'barcode', 'products_sku_key', 'product_units_barcode_key'].includes(f));
}

async function listProducts(isActive) {
    const products = await prisma.product.findMany({
        where: { isActive },
        orderBy: { id: 'asc' },
        include: {
            units: { orderBy: { id: 'asc' } },
            batches: { where: sellableBatchWhere(), select: { remainingQty: true } },
        },
    });
    return products.map((product) => ({
        id: product.id,
        sku: product.sku,
        name: product.name,
        base_unit: product.baseUnit,
        min_stock_threshold: product.minStockThreshold ?? 0,
        available_base_qty: sumAvailableQty(product.batches),
        units: product.units.map(formatUnit),
    }));
}

async function createProduct({ sku, name, base_unit, min_stock_threshold = 0, units }) {
    try {
        const created = await prisma.product.create({
            data: {
                sku,
                name,
                baseUnit: base_unit,
                minStockThreshold: min_stock_threshold,
                units: {
                    create: units.map((unit) => ({
                        unitName: unit.unit_name,
                        conversionRate: unit.conversion_rate,
                        barcode: unit.barcode ?? null,
                        price: toMoney(unit.price),
                    })),
                },
            },
            include: { units: { orderBy: { id: 'asc' } } },
        });
        return {
            id: created.id,
            sku: created.sku,
            name: created.name,
            base_unit: created.baseUnit,
            min_stock_threshold: created.minStockThreshold ?? 0,
            available_base_qty: 0,
            units: created.units.map(formatUnit),
        };
    } catch (error) {
        if (isCatalogConflict(error)) {
            throw Object.assign(new Error('Mã SKU hoặc mã vạch đã tồn tại.'), { status: 409 });
        }
        throw error;
    }
}

async function getProductByBarcode(barcode) {
    const match = await prisma.productUnit.findFirst({
        where: { barcode, product: { isActive: true } },
        include: {
            product: {
                include: {
                    batches: { where: sellableBatchWhere(), select: { remainingQty: true } },
                },
            },
        },
    });
    if (!match) {
        throw Object.assign(new Error('Không tìm thấy sản phẩm đang kinh doanh.'), { status: 404 });
    }
    return {
        id: match.product.id,
        sku: match.product.sku,
        name: match.product.name,
        base_unit: match.product.baseUnit,
        min_stock_threshold: match.product.minStockThreshold ?? 0,
        available_base_qty: sumAvailableQty(match.product.batches),
        unit: formatUnit(match),
    };
}

async function updateProduct(productId, { sku, name, is_active, min_stock_threshold }) {
    const data = {};
    if (sku !== undefined) data.sku = sku;
    if (name !== undefined) data.name = name;
    if (is_active !== undefined) data.isActive = is_active;
    if (min_stock_threshold !== undefined) data.minStockThreshold = min_stock_threshold;

    try {
        const product = await prisma.product.update({
            where: { id: productId },
            data,
            select: { id: true, sku: true, name: true, baseUnit: true, minStockThreshold: true, isActive: true },
        });
        return {
            id: product.id,
            sku: product.sku,
            name: product.name,
            base_unit: product.baseUnit,
            min_stock_threshold: product.minStockThreshold ?? 0,
            is_active: product.isActive,
        };
    } catch (error) {
        if (error?.code === 'P2025') {
            throw Object.assign(new Error('Không tìm thấy sản phẩm.'), { status: 404 });
        }
        if (isCatalogConflict(error)) {
            throw Object.assign(new Error('Mã SKU đã tồn tại.'), { status: 409 });
        }
        throw error;
    }
}

async function addProductUnit(productId, unit) {
    const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
    if (!product) {
        throw Object.assign(new Error('Không tìm thấy sản phẩm.'), { status: 404 });
    }
    try {
        const created = await prisma.productUnit.create({
            data: {
                productId,
                unitName: unit.unit_name,
                conversionRate: unit.conversion_rate,
                barcode: unit.barcode ?? null,
                price: toMoney(unit.price),
            },
            select: { id: true, unitName: true, conversionRate: true, barcode: true, price: true },
        });
        return formatUnit(created);
    } catch (error) {
        if (isCatalogConflict(error)) {
            throw Object.assign(new Error('Mã vạch đã tồn tại.'), { status: 409 });
        }
        throw error;
    }
}

async function updateProductUnit(productId, unitId, changes) {
    const { unit_name, barcode, price } = changes;
    const data = {};
    if (unit_name !== undefined) data.unitName = unit_name;
    if (Object.hasOwn(changes, 'barcode')) data.barcode = barcode ?? null;
    if (price !== undefined) data.price = toMoney(price);

    try {
        const unit = await prisma.productUnit.update({
            where: { id: unitId, productId },
            data,
            select: { id: true, unitName: true, conversionRate: true, barcode: true, price: true },
        });
        return formatUnit(unit);
    } catch (error) {
        if (error?.code === 'P2025') {
            throw Object.assign(new Error('Không tìm thấy đơn vị bán.'), { status: 404 });
        }
        if (isCatalogConflict(error)) {
            throw Object.assign(new Error('Mã vạch đã tồn tại.'), { status: 409 });
        }
        throw error;
    }
}

module.exports = {
    listProducts,
    createProduct,
    getProductByBarcode,
    updateProduct,
    addProductUnit,
    updateProductUnit,
};
