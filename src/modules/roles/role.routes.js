const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { listRoles, getRoleById, createRole, updateRole, deleteRole } = require('./role.service');

const idParam = z.coerce.number().int().min(1).max(2147483647);
const roleNameRule = z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,29}$/);
const descriptionRule = z.string().trim().min(1).max(200).refine((v) => !v.includes('\0'));

const createInput = z.strictObject({
    name: roleNameRule,
    description: descriptionRule.nullable().optional(),
});

const updateInput = z.strictObject({
    name: roleNameRule.optional(),
    description: descriptionRule.nullable().optional(),
}).refine((data) => Object.keys(data).length > 0);

router.use(auth);

router.get('/', authorize('ADMIN', 'MANAGER'), async (req, res) => {
    res.json(await listRoles());
});

router.get('/:id', authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const id = idParam.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: 'Mã vai trò không hợp lệ.' });
    res.json(await getRoleById(id.data));
});

router.post('/', authorize('ADMIN'), async (req, res) => {
    const input = createInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Thông tin vai trò không hợp lệ.' });
    res.status(201).json(await createRole(input.data));
});

router.patch('/:id', authorize('ADMIN'), async (req, res) => {
    const id = idParam.safeParse(req.params.id);
    const input = updateInput.safeParse(req.body);
    if (!id.success || !input.success) {
        return res.status(400).json({ message: 'Thông tin cập nhật vai trò không hợp lệ.' });
    }
    res.json(await updateRole(id.data, input.data));
});

router.delete('/:id', authorize('ADMIN'), async (req, res) => {
    const id = idParam.safeParse(req.params.id);
    if (!id.success) return res.status(400).json({ message: 'Mã vai trò không hợp lệ.' });
    await deleteRole(id.data);
    res.status(204).end();
});

module.exports = router;
