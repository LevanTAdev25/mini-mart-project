const prisma = require('../../config/prisma');
const { cached, bumpCache } = require('../../config/cache');
const { sellableBatchWhere } = require('../inventory/inventory.service');
const { toMoney } = require('../../utils/money');

const CATALOG_TTL = 600;

const formatUnit = (unit) => ({
    id: unit.id,
    unit_name: unit.unitName,
    conversion_rate: unit.conversionRate,
    barcode: unit.barcode,
    price: toMoney(unit.price),
});

function isCatalogConflict(error) {
    if (error?.code !== 'P2002') return false;
    const target = error.meta?.target;
    const fields = Array.isArray(target) ? target : [String(target ?? '')];
    return fields.some((f) => ['sku', 'barcode', 'products_sku_key', 'product_units_barcode_key'].includes(f));
}

async function listProducts({ isActive = true, search, page = 1, pageSize = 20 } = {}) {
    const loadPage = async () => {
        const where = { isActive };
        if (search) {
            where.OR = [
                { name: { contains: search, mode: 'insensitive' } },
                { sku: { contains: search, mode: 'insensitive' } },
            ];
        }
        const rows = await prisma.product.findMany({
            where,
            orderBy: { id: 'asc' },
            skip: (page - 1) * pageSize,
            take: pageSize + 1,
            include: { units: { orderBy: { id: 'asc' } } },
        });
        const items = rows.slice(0, pageSize).map((product) => ({
            id: product.id,
            sku: product.sku,
            name: product.name,
            base_unit: product.baseUnit,
            min_stock_threshold: product.minStockThreshold ?? 0,
            units: product.units.map(formatUnit),
        }));
        return { items, hasMore: rows.length > pageSize };
    };

    const { items: products, hasMore } = search
        ? await loadPage()
        : await cached('catalog', `products:list:${isActive}:${page}:${pageSize}`, CATALOG_TTL, loadPage);

    const stockRows = products.length > 0
        ? await prisma.inventoryBatch.groupBy({
            by: ['productId'],
            where: { ...sellableBatchWhere(), productId: { in: products.map((p) => p.id) } },
            _sum: { remainingQty: true },
        })
        : [];
    const stockByProduct = new Map(stockRows.map((row) => [row.productId, row._sum.remainingQty ?? 0]));
    return {
        rows: products.map((product) => ({
            ...product,
            available_base_qty: stockByProduct.get(product.id) ?? 0,
        })),
        page,
        pageSize,
        hasMore,
    };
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
        await bumpCache('catalog', 'inventory');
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
    const meta = await cached('catalog', `products:barcode:${barcode}`, CATALOG_TTL, async () => {
        const match = await prisma.productUnit.findFirst({
            where: { barcode, product: { isActive: true } },
            include: {
                product: { select: { id: true, sku: true, name: true, baseUnit: true, minStockThreshold: true } },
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
            unit: formatUnit(match),
        };
    });

    const agg = await prisma.inventoryBatch.aggregate({
        where: { productId: meta.id, ...sellableBatchWhere() },
        _sum: { remainingQty: true },
    });
    return { ...meta, available_base_qty: agg._sum.remainingQty ?? 0 };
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
        await bumpCache('catalog', 'inventory', 'reports');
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
        await bumpCache('catalog');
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
        await bumpCache('catalog');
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
