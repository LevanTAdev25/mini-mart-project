const router = require('express').Router();
const pool = require('../../config/db');
const auth = require('../../middlewares/auth');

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

module.exports = router;
