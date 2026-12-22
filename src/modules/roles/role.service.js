const prisma = require('../../config/prisma');

const SYSTEM_ROLES = new Set(['ADMIN', 'MANAGER', 'CASHIER']);

const roleSelect = {
    id: true,
    name: true,
    description: true,
    createdAt: true,
    _count: { select: { users: true } },
};

const formatRole = (role) => ({
    id: role.id,
    name: role.name,
    description: role.description,
    createdAt: role.createdAt,
    userCount: role._count?.users ?? 0,
});

async function listRoles() {
    const roles = await prisma.role.findMany({ orderBy: { id: 'asc' }, select: roleSelect });
    return roles.map(formatRole);
}

async function getRoleById(id) {
    const role = await prisma.role.findUnique({ where: { id }, select: roleSelect });
    if (!role) {
        throw Object.assign(new Error('Không tìm thấy vai trò.'), { status: 404 });
    }
    return formatRole(role);
}

async function createRole({ name, description }) {
    try {
        const created = await prisma.role.create({
            data: { name, description: description ?? null },
            select: roleSelect,
        });
        return formatRole(created);
    } catch (error) {
        if (error?.code === 'P2002') {
            throw Object.assign(new Error('Tên vai trò đã tồn tại.'), { status: 409 });
        }
        throw error;
    }
}

async function updateRole(id, changes) {
    const existing = await prisma.role.findUnique({
        where: { id },
        select: { id: true, name: true },
    });
    if (!existing) {
        throw Object.assign(new Error('Không tìm thấy vai trò.'), { status: 404 });
    }
    if (SYSTEM_ROLES.has(existing.name) && changes.name !== undefined && changes.name !== existing.name) {
        throw Object.assign(new Error('Không thể đổi tên vai trò mặc định của hệ thống.'), { status: 409 });
    }

    const data = {};
    if (changes.name !== undefined) data.name = changes.name;
    if (Object.hasOwn(changes, 'description')) data.description = changes.description ?? null;

    try {
        const updated = await prisma.role.update({
            where: { id },
            data,
            select: roleSelect,
        });
        return formatRole(updated);
    } catch (error) {
        if (error?.code === 'P2002') {
            throw Object.assign(new Error('Tên vai trò đã tồn tại.'), { status: 409 });
        }
        if (error?.code === 'P2025') {
            throw Object.assign(new Error('Không tìm thấy vai trò.'), { status: 404 });
        }
        throw error;
    }
}

async function deleteRole(id) {
    const existing = await prisma.role.findUnique({
        where: { id },
        select: { id: true, name: true, _count: { select: { users: true } } },
    });
    if (!existing) {
        throw Object.assign(new Error('Không tìm thấy vai trò.'), { status: 404 });
    }
    if (SYSTEM_ROLES.has(existing.name)) {
        throw Object.assign(new Error('Không thể xóa vai trò mặc định của hệ thống.'), { status: 409 });
    }
    if (existing._count.users > 0) {
        throw Object.assign(new Error('Không thể xóa vai trò đang được gán cho tài khoản.'), { status: 409 });
    }

    try {
        await prisma.role.delete({ where: { id } });
    } catch (error) {
        if (error?.code === 'P2003') {
            throw Object.assign(new Error('Không thể xóa vai trò đang được gán cho tài khoản.'), { status: 409 });
        }
        if (error?.code === 'P2025') {
            throw Object.assign(new Error('Không tìm thấy vai trò.'), { status: 404 });
        }
        throw error;
    }
}

module.exports = { listRoles, getRoleById, createRole, updateRole, deleteRole };
