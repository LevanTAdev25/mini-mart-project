const crypto = require('crypto');
const prisma = require('../../config/prisma');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function signAccessToken(user) {
    return jwt.sign(
        { id: user.id, role: user.role, username: user.username, tokenUse: 'access' },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRES || '15m' }
    );
}

async function issueRefreshToken(tx, userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    await tx.refreshToken.create({
        data: {
            userId,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
        },
    });
    return token;
}

async function login(username, password) {
    const user = await prisma.user.findFirst({
        where: { username, isActive: true },
        select: { id: true, username: true, passwordHash: true, role: true },
    });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
        const err = new Error('Tên đăng nhập hoặc mật khẩu không đúng.');
        err.status = 401;
        throw err;
    }
    const accessToken = signAccessToken(user);
    const refreshToken = await issueRefreshToken(prisma, user.id);
    return { accessToken, refreshToken, user: { id: user.id, role: user.role } };
}

async function refreshAccessToken(token) {
    const invalidToken = () => Object.assign(new Error('Mã làm mới phiên đăng nhập không hợp lệ hoặc đã hết hạn.'), { status: 401 });
    const now = new Date();
    const tokenHash = hashToken(token);

    return prisma.$transaction(async (tx) => {
        const row = await tx.refreshToken.findUnique({
            where: { tokenHash },
            select: { id: true, userId: true },
        });
        if (!row) throw invalidToken();

        // Atomic delete with expiry guard prevents concurrent refresh replay.
        const deleted = await tx.refreshToken.deleteMany({
            where: { id: row.id, expiresAt: { gt: now } },
        });
        if (deleted.count !== 1) throw invalidToken();

        const user = await tx.user.findFirst({
            where: { id: row.userId, isActive: true },
            select: { id: true, username: true, role: true },
        });
        if (!user) throw invalidToken();

        const refreshToken = await issueRefreshToken(tx, user.id);
        return { accessToken: signAccessToken(user), refreshToken };
    });
}

async function revokeToken(token) {
    await prisma.refreshToken.deleteMany({ where: { tokenHash: hashToken(token) } });
}

async function revokeAllTokens(userId) {
    return prisma.refreshToken.deleteMany({ where: { userId } });
}

async function cleanupExpiredTokens() {
    const deleted = await prisma.refreshToken.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    return deleted.count;
}

async function getProfile(userId) {
    const user = await prisma.user.findFirst({
        where: { id: userId, isActive: true },
        select: { id: true, username: true, fullName: true, role: true, isActive: true, createdAt: true },
    });
    if (!user) {
        throw Object.assign(new Error('Mã xác thực không hợp lệ hoặc đã hết hạn.'), { status: 401 });
    }
    return user;
}

async function changePassword(userId, currentPassword, newPassword) {
    const user = await prisma.user.findFirst({
        where: { id: userId, isActive: true },
        select: { id: true, passwordHash: true },
    });
    if (!user) {
        throw Object.assign(new Error('Mã xác thực không hợp lệ hoặc đã hết hạn.'), { status: 401 });
    }
    if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
        throw Object.assign(new Error('Mật khẩu hiện tại không đúng.'), { status: 401 });
    }
    const passwordHash = await bcrypt.hash(newPassword, 12);
    await prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: userId }, data: { passwordHash } });
        await tx.refreshToken.deleteMany({ where: { userId } });
    });
}

module.exports = {
    login,
    refreshAccessToken,
    revokeToken,
    revokeAllTokens,
    cleanupExpiredTokens,
    getProfile,
    changePassword,
};
