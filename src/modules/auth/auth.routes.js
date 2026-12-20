const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const {
    login,
    refreshAccessToken,
    revokeToken,
    revokeAllTokens,
    getProfile,
    changePassword,
} = require('./auth.service');

const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test',
    message: { message: 'Quá nhiều lần đăng nhập. Vui lòng thử lại sau 15 phút.' },
});

const refreshLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => process.env.NODE_ENV === 'test',
    message: { message: 'Quá nhiều yêu cầu làm mới phiên. Vui lòng thử lại sau 15 phút.' },
});

const noNul = (v) => !v.includes('\0');
const credentials = z.object({
    username: z.string().trim().min(1).max(50).refine(noNul),
    password: z.string().min(1).refine(noNul),
});
const refreshInput = z.object({ refreshToken: z.string().min(1).refine(noNul) });
const passwordChangeInput = z.strictObject({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(8).max(72)
        .refine((value) => value.trim().length > 0 && !value.includes('\0') && !bcrypt.truncates(value)),
});

router.post('/login', loginLimiter, async (req, res) => {
    const input = credentials.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Tên đăng nhập hoặc mật khẩu sai định dạng.' });

    const { username, password } = input.data;
    res.json(await login(username, password));
});

router.post('/refresh', refreshLimiter, async (req, res) => {
    const input = refreshInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Dữ liệu làm mới phiên đăng nhập không hợp lệ.' });
    res.json(await refreshAccessToken(input.data.refreshToken));
});

router.post('/logout', async (req, res) => {
    const input = refreshInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Dữ liệu đăng xuất không hợp lệ.' });
    await revokeToken(input.data.refreshToken);
    res.status(204).end();
});

router.post('/logout-all', auth, async (req, res) => {
    await revokeAllTokens(req.user.id);
    res.status(204).end();
});

router.get('/me', auth, async (req, res) => {
    res.json(await getProfile(req.user.id));
});

router.post('/change-password', auth, async (req, res) => {
    const input = passwordChangeInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Thông tin đổi mật khẩu không hợp lệ.' });
    await changePassword(req.user.id, input.data.currentPassword, input.data.newPassword);
    res.status(204).end();
});

module.exports = router;
