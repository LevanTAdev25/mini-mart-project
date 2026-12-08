const router = require('express').Router();
const { z } = require('zod');
const pool = require('../../config/db');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { maxAmount, toMoney } = require('../../utils/money');

const productInput = z.object({
    sku: z.string().trim().min(1).max(50),
    name: z.string().trim().min(1).max(200),
    base_unit: z.string().trim().min(1).max(20),
    units: z.array(z.object({
        unit_name: z.string().trim().min(1).max(30),
        conversion_rate: z.number().int().min(1).max(2147483647),
        barcode: z.string().trim().min(1).max(50).nullish(),
        price: z.number().min(0).max(maxAmount),
    })).min(1),
});

router.get('/', auth, async (req, res) => {
    const { rows } = await pool.query(`
        SELECT p.id, p.sku, p.name, p.base_unit,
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
        WHERE p.is_active = TRUE
        GROUP BY p.id
        ORDER BY p.id
    `);
    res.json(rows);
});

router.post('/', auth, authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const input = productInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Invalid product data' });

    const { sku, name, base_unit, units } = input.data;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: [product] } = await client.query(
            `INSERT INTO products(sku, name, base_unit) VALUES ($1,$2,$3)
             RETURNING id, sku, name, base_unit`,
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
        if (error.code === '23505' && ['products_sku_key', 'product_units_barcode_key'].includes(error.constraint)) {
            return res.status(409).json({ message: 'SKU or barcode already exists' });
        }
        throw error;
    } finally {
        client.release();
    }
});

module.exports = router;
