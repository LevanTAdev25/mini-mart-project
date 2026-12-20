const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { maxAmount } = require('../../utils/money');
const {
    listProducts,
    createProduct,
    getProductByBarcode,
    updateProduct,
    addProductUnit,
    updateProductUnit,
} = require('./product.service');

const id = z.coerce.number().int().min(1).max(2147483647);
const nonNegInt = z.number().int().min(0).max(2147483647);
const noNul = (v) => !v.includes('\0');
const sellingUnit = z.object({
    unit_name: z.string().trim().min(1).max(30).refine(noNul),
    conversion_rate: z.number().int().min(1).max(2147483647),
    barcode: z.string().trim().min(1).max(50).refine(noNul).nullish(),
    price: z.number().min(0).max(maxAmount),
});
const productInput = z.object({
    sku: z.string().trim().min(1).max(50).refine(noNul),
    name: z.string().trim().min(1).max(200).refine(noNul),
    base_unit: z.string().trim().min(1).max(20).refine(noNul),
    min_stock_threshold: nonNegInt.default(0),
    units: z.array(sellingUnit).min(1),
});
const productChanges = productInput.pick({ sku: true, name: true })
    .extend({ is_active: z.boolean(), min_stock_threshold: nonNegInt })
    .partial().strict().refine((data) => Object.keys(data).length > 0);
const unitChanges = sellingUnit.pick({ unit_name: true, barcode: true, price: true })
    .partial().strict().refine((data) => Object.keys(data).length > 0);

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
    res.json(await listProducts(res.locals.isActive));
});

router.post('/', auth, authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const input = productInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Thông tin sản phẩm không hợp lệ.' });

    res.status(201).json(await createProduct(input.data));
});

router.get('/barcode/:barcode', auth, async (req, res) => {
    const barcode = z.string().trim().min(1).max(50).refine(noNul).safeParse(req.params.barcode);
    if (!barcode.success) return res.status(400).json({ message: 'Mã vạch không hợp lệ.' });

    res.json(await getProductByBarcode(barcode.data));
});

router.patch('/:productId', auth, authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const productId = id.safeParse(req.params.productId);
    const input = productChanges.safeParse(req.body);
    if (!productId.success || !input.success) return res.status(400).json({ message: 'Thông tin cập nhật sản phẩm không hợp lệ.' });

    res.json(await updateProduct(productId.data, input.data));
});

router.post('/:productId/units', auth, authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const productId = id.safeParse(req.params.productId);
    const input = sellingUnit.safeParse(req.body);
    if (!productId.success || !input.success) {
        return res.status(400).json({ message: 'Thông tin đơn vị bán không hợp lệ.' });
    }

    res.status(201).json(await addProductUnit(productId.data, input.data));
});

router.patch('/:productId/units/:unitId', auth, authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const productId = id.safeParse(req.params.productId);
    const unitId = id.safeParse(req.params.unitId);
    const input = unitChanges.safeParse(req.body);
    if (!productId.success || !unitId.success || !input.success) {
        return res.status(400).json({ message: 'Thông tin cập nhật đơn vị bán không hợp lệ.' });
    }

    res.json(await updateProductUnit(productId.data, unitId.data, input.data));
});

module.exports = router;
