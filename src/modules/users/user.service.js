const bcrypt = require('bcryptjs');
const prisma = require('../../config/prisma');
const { setUserRevokedBefore } = require('../../config/cache');

const formatUser = (user) => ({
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    role: user.role.name,
    ...(user.isActive !== undefined ? { isActive: user.isActive } : {}),
    ...(user.createdAt !== undefined ? { createdAt: user.createdAt } : {}),
});

async function createEmployee({ username, password, fullName, role }) {
    const passwordHash = await bcrypt.hash(password, 12);
    try {
        const created = await prisma.user.create({
            data: {
                username,
                passwordHash,
                fullName: fullName ?? null,
                role: { connect: { name: role } },
            },
            select: { id: true, username: true, fullName: true, role: { select: { name: true } } },
        });
        return formatUser(created);
    } catch (error) {
        if (error?.code === 'P2002') {
            throw Object.assign(new Error('Tên đăng nhập đã tồn tại.'), { status: 409 });
        }
        throw error;
    }
}

async function listUsers({ role, isActive, page, pageSize }) {
    const where = {};
    if (role !== undefined) where.role = { name: role };
    if (isActive !== undefined) where.isActive = isActive;

    const users = await prisma.user.findMany({
        where,
        orderBy: { id: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize + 1,
        select: { id: true, username: true, fullName: true, isActive: true, createdAt: true, role: { select: { name: true } } },
    });
    return {
        rows: users.slice(0, pageSize).map(formatUser),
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
    if (changes.role !== undefined) data.role = { connect: { name: changes.role } };
    if (changes.isActive !== undefined) data.isActive = changes.isActive;

    let shouldRevoke = false;
    const updated = await prisma.$transaction(async (tx) => {
        const existing = await tx.user.findUnique({
            where: { id: targetId },
            select: { id: true, role: { select: { name: true } } },
        });
        if (!existing) {
            throw Object.assign(new Error('Không tìm thấy tài khoản nhân viên.'), { status: 404 });
        }
        if (existing.role.name === 'ADMIN' && actorId !== targetId) {
            throw Object.assign(new Error('Không thể chỉnh sửa tài khoản quản trị viên khác.'), { status: 403 });
        }

        const user = await tx.user.update({
            where: { id: targetId },
            data,
            select: { id: true, username: true, fullName: true, isActive: true, role: { select: { name: true } } },
        });
        shouldRevoke = changes.isActive === false || (changes.role !== undefined && changes.role !== existing.role.name);
        if (shouldRevoke) {
            await tx.refreshToken.deleteMany({ where: { userId: targetId } });
        }
        return formatUser(user);
    });
    if (shouldRevoke) await setUserRevokedBefore(targetId);
    return updated;
}

async function resetEmployeePassword(actorId, targetId, newPassword) {
    const passwordHash = await bcrypt.hash(newPassword, 12);
    await prisma.$transaction(async (tx) => {
        const existing = await tx.user.findUnique({
            where: { id: targetId },
            select: { id: true, role: { select: { name: true } } },
        });
        if (!existing) {
            throw Object.assign(new Error('Không tìm thấy tài khoản nhân viên.'), { status: 404 });
        }
        if (existing.role.name === 'ADMIN' && actorId !== targetId) {
            throw Object.assign(new Error('Không thể chỉnh sửa tài khoản quản trị viên khác.'), { status: 403 });
        }

        await tx.user.update({ where: { id: targetId }, data: { passwordHash } });
        await tx.refreshToken.deleteMany({ where: { userId: targetId } });
    });
    await setUserRevokedBefore(targetId);
}

module.exports = { createEmployee, listUsers, updateEmployee, resetEmployeePassword };
