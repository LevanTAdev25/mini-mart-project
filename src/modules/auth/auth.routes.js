const router = require('express').Router();
const { z } = require('zod');
const { login } = require('./auth.service');

const credentials = z.object({
    username: z.string().trim().min(1).max(50),
    password: z.string().min(1),
});

router.post('/login', async (req, res) => {
    const input = credentials.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Invalid username or password' });

    const { username, password } = input.data;
    res.json(await login(username, password));
});

module.exports = router;
