const router = require('express').Router();
const { z } = require('zod');
const pool = require('../../config/db');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');

const date = z.iso.date().refine(value => value >= '0001-01-01');
const history = z.object({
    from: date.optional(),
    to: date.optional(),
    page: z.coerce.number().int().min(1).max(2147483647).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
}).strict().refine(({ from, to }) => !from || !to || from <= to);
const orderId = z.string().regex(/^[1-9]\d{0,18}$/)
    .refine(id => id.length < 19 || id <= '9223372036854775807');

const summary = `o.id AS "orderId", o.order_code AS "orderCode", o.created_at AS "createdAt",
    o.cashier_id AS "cashierId", o.shift_id AS "shiftId", o.status,
    o.subtotal, o.discount_total AS "discountTotal", o.total`;

router.use(auth, authorize('CASHIER', 'MANAGER', 'ADMIN'), (req, res, next) => {
    if (req.user.role === 'CASHIER') {
        if (!z.int32().positive().safeParse(req.user.id).success) {
            return res.status(401).json({ message: 'Mã xác thực không hợp lệ.' });
        }
        res.locals.cashierId = req.user.id;
    } else {
        res.locals.cashierId = null;
    }
    next();
});

router.get('/', async (req, res) => {
    const input = history.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc lịch sử hóa đơn không hợp lệ.' });
    const { from, to, page, pageSize } = input.data;
    const { rows } = await pool.query(
        `SELECT ${summary} FROM orders o
         WHERE ($1::int IS NULL OR o.cashier_id = $1)
           AND ($2::date IS NULL OR o.created_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
           AND ($3::date IS NULL OR o.created_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT $4 OFFSET $5`,
        [res.locals.cashierId, from, to, pageSize + 1, (page - 1) * pageSize]
    );
    res.json({ rows: rows.slice(0, pageSize), page, pageSize, hasMore: rows.length > pageSize });
});

router.get('/:id', async (req, res) => {
    const id = orderId.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: 'Mã hóa đơn không hợp lệ.' });
    const { rows: [order] } = await pool.query(
        `SELECT ${summary},
            ARRAY(
                SELECT json_build_object(
                    'productId', i.product_id, 'productName', p.name,
                    'unitId', i.unit_id, 'unitName', u.unit_name,
                    'qty', i.qty, 'baseQty', i.base_qty,
                    'unitPrice', i.unit_price::text, 'lineTotal', i.line_total::text
                )
                FROM order_items i
                LEFT JOIN products p ON p.id = i.product_id
                LEFT JOIN product_units u ON u.id = i.unit_id
                WHERE i.order_id = o.id ORDER BY i.id
            ) AS items,
            ARRAY(
                SELECT json_build_object('method', method, 'amount', amount::text)
                FROM payments WHERE order_id = o.id ORDER BY id
            ) AS payments
         FROM orders o
         WHERE o.id = $2 AND ($1::int IS NULL OR o.cashier_id = $1)`,
        [res.locals.cashierId, id.data]
    );
    if (!order) return res.status(404).json({ message: 'Không tìm thấy hóa đơn.' });
    res.json(order);
});

module.exports = router;
