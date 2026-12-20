const bcrypt = require('bcryptjs');
const prisma = require('../../config/prisma');

async function createEmployee({ username, password, fullName, role }) {
    const passwordHash = await bcrypt.hash(password, 12);
    try {
        return await prisma.user.create({
            data: { username, passwordHash, fullName: fullName ?? null, role },
            select: { id: true, username: true, fullName: true, role: true },
        });
    } catch (error) {
        if (error?.code === 'P2002') {
            throw Object.assign(new Error('Tên đăng nhập đã tồn tại.'), { status: 409 });
        }
        throw error;
    }
}

module.exports = { createEmployee };
