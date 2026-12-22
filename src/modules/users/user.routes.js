const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');
const { createEmployee, listUsers, updateEmployee, resetEmployeePassword } = require('./user.service');

const idParam = z.coerce.number().int().min(1).max(2147483647);
const passwordRule = z.string().min(8).max(72)
    .refine((value) => value.trim().length > 0 && !value.includes('\0') && !bcrypt.truncates(value));
const fullNameRule = z.string().trim().min(1).max(100).refine((value) => !value.includes('\0'));

const employeeInput = z.strictObject({
    username: z.string().trim().min(1).max(50).refine((value) => !value.includes('\0')),
    password: passwordRule,
    fullName: fullNameRule.optional(),
    role: z.enum(['MANAGER', 'CASHIER']).default('CASHIER'),
});

const listQuery = z.strictObject({
    role: z.enum(['ADMIN', 'MANAGER', 'CASHIER']).optional(),
    isActive: z.enum(['true', 'false']).optional(),
    page: z.coerce.number().int().min(1).max(2147483647).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const updateInput = z.strictObject({
    fullName: fullNameRule.nullable().optional(),
    role: z.enum(['MANAGER', 'CASHIER']).optional(),
    isActive: z.boolean().optional(),
}).refine((data) => Object.keys(data).length > 0);

const resetPasswordInput = z.strictObject({
    newPassword: passwordRule,
});

router.use(auth);

router.get('/', authorize('ADMIN', 'MANAGER'), async (req, res) => {
    const input = listQuery.safeParse(req.query);
    if (!input.success) return res.status(400).json({ message: 'Bộ lọc danh sách tài khoản không hợp lệ.' });

    const { role, isActive, page, pageSize } = input.data;
    res.json(await listUsers({
        role,
        isActive: isActive === undefined ? undefined : isActive === 'true',
        page,
        pageSize,
    }));
});

router.post('/', authorize('ADMIN'), async (req, res) => {
    const input = employeeInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Thông tin tài khoản nhân viên không hợp lệ.' });

    res.status(201).json(await createEmployee(input.data));
});

router.patch('/:id', authorize('ADMIN'), async (req, res) => {
    const targetId = idParam.safeParse(req.params.id);
    const input = updateInput.safeParse(req.body);
    if (!targetId.success || !input.success) {
        return res.status(400).json({ message: 'Thông tin cập nhật tài khoản không hợp lệ.' });
    }

    res.json(await updateEmployee(req.user.id, targetId.data, input.data));
});

router.patch('/:id/reset-password', authorize('ADMIN'), async (req, res) => {
    const targetId = idParam.safeParse(req.params.id);
    const input = resetPasswordInput.safeParse(req.body);
    if (!targetId.success || !input.success) {
        return res.status(400).json({ message: 'Thông tin đặt lại mật khẩu không hợp lệ.' });
    }

    await resetEmployeePassword(req.user.id, targetId.data, input.data.newPassword);
    res.status(204).end();
});

module.exports = router;
