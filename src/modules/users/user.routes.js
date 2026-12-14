const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const pool = require('../../config/db');
const auth = require('../../middlewares/auth');
const authorize = require('../../middlewares/rbac');

const employeeInput = z.strictObject({
    username: z.string().trim().min(1).max(50).refine((value) => !value.includes('\0')),
    password: z.string().min(8).max(72)
        .refine((value) => value.trim().length > 0 && !value.includes('\0') && !bcrypt.truncates(value)),
    fullName: z.string().trim().min(1).max(100).refine((value) => !value.includes('\0')).optional(),
    role: z.enum(['MANAGER', 'CASHIER']).default('CASHIER'),
});

router.post('/', auth, authorize('ADMIN'), async (req, res) => {
    const input = employeeInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Thông tin tài khoản nhân viên không hợp lệ.' });

    const { username, password, fullName, role } = input.data;
    const passwordHash = await bcrypt.hash(password, 12);
    const { rows: [employee] } = await pool.query(
        `INSERT INTO users (username, password_hash, full_name, role)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (username) DO NOTHING
         RETURNING id, username, full_name AS "fullName", role`,
        [username, passwordHash, fullName ?? null, role]
    );
    if (!employee) return res.status(409).json({ message: 'Tên đăng nhập đã tồn tại.' });

    res.status(201).json(employee);
});

module.exports = router;
