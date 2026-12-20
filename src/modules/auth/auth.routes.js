const router = require('express').Router();
const { z } = require('zod');
const auth = require('../../middlewares/auth');
const { login, refreshAccessToken, revokeToken, revokeAllTokens } = require('./auth.service');

const credentials = z.object({
    username: z.string().trim().min(1).max(50),
    password: z.string().min(1),
});
const refreshInput = z.object({ refreshToken: z.string().min(1) });

router.post('/login', async (req, res) => {
    const input = credentials.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Tên đăng nhập hoặc mật khẩu sai định dạng.' });

    const { username, password } = input.data;
    res.json(await login(username, password));
});

router.post('/refresh', async (req, res) => {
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

module.exports = router;
