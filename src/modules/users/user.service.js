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

async function listUsers({ role, isActive, page, pageSize }) {
    const where = {};
    if (role !== undefined) where.role = role;
    if (isActive !== undefined) where.isActive = isActive;

    const users = await prisma.user.findMany({
        where,
        orderBy: { id: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize + 1,
        select: { id: true, username: true, fullName: true, role: true, isActive: true, createdAt: true },
    });
    return {
        rows: users.slice(0, pageSize),
        page,
        pageSize,
        hasMore: users.length > pageSize,
    };
}

async function updateEmployee(actorId, targetId, changes) {
    if (actorId === targetId && (changes.isActive === false || changes.role !== undefined)) {
        throw Object.assign(new Error('Không thể tự khóa hoặc thay đổi vai trò của chính mình.'), { status: 400 });
    }

    const data = {};
    if (Object.hasOwn(changes, 'fullName')) data.fullName = changes.fullName ?? null;
    if (changes.role !== undefined) data.role = changes.role;
    if (changes.isActive !== undefined) data.isActive = changes.isActive;

    return prisma.$transaction(async (tx) => {
        const existing = await tx.user.findUnique({
            where: { id: targetId },
            select: { id: true, role: true },
        });
        if (!existing) {
            throw Object.assign(new Error('Không tìm thấy tài khoản nhân viên.'), { status: 404 });
        }
        if (existing.role === 'ADMIN' && actorId !== targetId) {
            throw Object.assign(new Error('Không thể chỉnh sửa tài khoản quản trị viên khác.'), { status: 403 });
        }

        const updated = await tx.user.update({
            where: { id: targetId },
            data,
            select: { id: true, username: true, fullName: true, role: true, isActive: true },
        });
        if (changes.isActive === false) {
            await tx.refreshToken.deleteMany({ where: { userId: targetId } });
        }
        return updated;
    });
}

async function resetEmployeePassword(actorId, targetId, newPassword) {
    const passwordHash = await bcrypt.hash(newPassword, 12);
    await prisma.$transaction(async (tx) => {
        const existing = await tx.user.findUnique({
            where: { id: targetId },
            select: { id: true, role: true },
        });
        if (!existing) {
            throw Object.assign(new Error('Không tìm thấy tài khoản nhân viên.'), { status: 404 });
        }
        if (existing.role === 'ADMIN' && actorId !== targetId) {
            throw Object.assign(new Error('Không thể chỉnh sửa tài khoản quản trị viên khác.'), { status: 403 });
        }

        await tx.user.update({ where: { id: targetId }, data: { passwordHash } });
        await tx.refreshToken.deleteMany({ where: { userId: targetId } });
    });
}

module.exports = { createEmployee, listUsers, updateEmployee, resetEmployeePassword };
