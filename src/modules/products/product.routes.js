const router = require('express').Router();
const { z } = require('zod');
const pool = require('../../config/db');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { sellableBatchCondition } = require('../inventory/inventory.service');
const { maxAmount, toMoney } = require('../../utils/money');

const id = z.coerce.number().int().min(1).max(2147483647);
const sellingUnit = z.object({
    unit_name: z.string().trim().min(1).max(30),
    conversion_rate: z.number().int().min(1).max(2147483647),
    barcode: z.string().trim().min(1).max(50).nullish(),
    price: z.number().min(0).max(maxAmount),
});
const productInput = z.object({
    sku: z.string().trim().min(1).max(50),
    name: z.string().trim().min(1).max(200),
    base_unit: z.string().trim().min(1).max(20),
    units: z.array(sellingUnit).min(1),
});
const productChanges = productInput.pick({ sku: true, name: true }).extend({ is_active: z.boolean() })
    .partial().strict().refine((data) => Object.keys(data).length > 0);
const unitChanges = sellingUnit.pick({ unit_name: true, barcode: true, price: true })
    .partial().strict().refine((data) => Object.keys(data).length > 0);

const availableBaseQty = `(
    SELECT COALESCE(SUM(remaining_qty), 0)::double precision
    FROM inventory_batches
    WHERE product_id = p.id AND ${sellableBatchCondition}
) AS available_base_qty`;

function isCatalogConflict(error) {
    return error.code === '23505' && ['products_sku_key', 'product_units_barcode_key'].includes(error.constraint);
}

const activeFilter = z.enum(['true', 'false']).default('true');
const requireManager = authorize('ADMIN', 'MANAGER');

function filterCatalog(req, res, next) {
    const filter = activeFilter.safeParse(req.query.is_active);
    if (!filter.success) return res.status(400).json({ message: 'is_active phải là true hoặc false.' });
    res.locals.isActive = filter.data === 'true';
    if (!res.locals.isActive) return requireManager(req, res, next);
    next();
}

router.get('/', auth, filterCatalog, async (req, res) => {
    const { rows } = await pool.query(`
        SELECT p.id, p.sku, p.name, p.base_unit, ${availableBaseQty},
            COALESCE(
                json_agg(json_build_object(
                    'id', u.id, 'unit_name', u.unit_name,
                    'conversion_rate', u.conversion_rate,
                    'barcode', u.barcode, 'price', u.price::text
                ) ORDER BY u.id) FILTER (WHERE u.id IS NOT NULL),
                '[]'::json
            ) AS units
        FROM products p
        LEFT JOIN product_units u ON u.product_id = p.id
        WHERE p.is_active = $1
        GROUP BY p.id
        ORDER BY p.id
    `, [res.locals.isActive]);
    res.json(rows);
});

router.post('/', auth, authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const input = productInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Thông tin sản phẩm không hợp lệ.' });

    const { sku, name, base_unit, units } = input.data;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: [product] } = await client.query(
            `INSERT INTO products(sku, name, base_unit) VALUES ($1,$2,$3)
             RETURNING id, sku, name, base_unit, 0 AS available_base_qty`,
            [sku, name, base_unit]
        );
        product.units = [];
        for (const unit of units) {
            const { rows: [created] } = await client.query(
                `INSERT INTO product_units(product_id, unit_name, conversion_rate, barcode, price)
                 VALUES ($1,$2,$3,$4,$5) RETURNING id, unit_name, conversion_rate, barcode, price`,
                [product.id, unit.unit_name, unit.conversion_rate, unit.barcode, toMoney(unit.price)]
            );
            product.units.push(created);
        }
        await client.query('COMMIT');
        res.status(201).json(product);
    } catch (error) {
        await client.query('ROLLBACK');
        if (isCatalogConflict(error)) {
            return res.status(409).json({ message: 'Mã SKU hoặc mã vạch đã tồn tại.' });
        }
        throw error;
    } finally {
        client.release();
    }
});

router.get('/barcode/:barcode', auth, async (req, res) => {
    const barcode = z.string().trim().min(1).max(50).safeParse(req.params.barcode);
    if (!barcode.success) return res.status(400).json({ message: 'Mã vạch không hợp lệ.' });

    const { rows: [match] } = await pool.query(
        `SELECT p.id, p.sku, p.name, p.base_unit, ${availableBaseQty},
                json_build_object('id', u.id, 'unit_name', u.unit_name,
                    'conversion_rate', u.conversion_rate, 'barcode', u.barcode, 'price', u.price::text) AS unit
         FROM product_units u JOIN products p ON p.id=u.product_id
         WHERE u.barcode=$1 AND p.is_active=TRUE`,
        [barcode.data]
    );
    if (!match) return res.status(404).json({ message: 'Không tìm thấy sản phẩm đang kinh doanh.' });
    res.json(match);
});

router.patch('/:productId', auth, authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const productId = id.safeParse(req.params.productId);
    const input = productChanges.safeParse(req.body);
    if (!productId.success || !input.success) return res.status(400).json({ message: 'Thông tin cập nhật sản phẩm không hợp lệ.' });

    const { sku, name, is_active } = input.data;
    try {
        const { rows: [product] } = await pool.query(
            `UPDATE products
             SET sku=COALESCE($2, sku), name=COALESCE($3, name), is_active=COALESCE($4, is_active)
             WHERE id=$1 RETURNING id, sku, name, base_unit, is_active`,
            [productId.data, sku, name, is_active]
        );
        if (!product) return res.status(404).json({ message: 'Không tìm thấy sản phẩm.' });
        res.json(product);
    } catch (error) {
        if (isCatalogConflict(error)) return res.status(409).json({ message: 'Mã SKU đã tồn tại.' });
        throw error;
    }
});

router.patch('/:productId/units/:unitId', auth, authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const productId = id.safeParse(req.params.productId);
    const unitId = id.safeParse(req.params.unitId);
    const input = unitChanges.safeParse(req.body);
    if (!productId.success || !unitId.success || !input.success) {
        return res.status(400).json({ message: 'Thông tin cập nhật đơn vị bán không hợp lệ.' });
    }

    const { unit_name, barcode, price } = input.data;
    try {
        const { rows: [unit] } = await pool.query(
            `UPDATE product_units
             SET unit_name=COALESCE($3, unit_name),
                 barcode=CASE WHEN $4::boolean THEN $5 ELSE barcode END,
                 price=COALESCE($6, price)
             WHERE product_id=$1 AND id=$2
             RETURNING id, unit_name, conversion_rate, barcode, price`,
            [productId.data, unitId.data, unit_name, Object.hasOwn(input.data, 'barcode'), barcode,
                price === undefined ? null : toMoney(price)]
        );
        if (!unit) return res.status(404).json({ message: 'Không tìm thấy đơn vị bán.' });
        res.json(unit);
    } catch (error) {
        if (isCatalogConflict(error)) return res.status(409).json({ message: 'Mã vạch đã tồn tại.' });
        throw error;
    }
});

module.exports = router;
