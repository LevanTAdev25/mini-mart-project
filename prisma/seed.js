const bcrypt = require('bcryptjs');
const prisma = require('../src/config/prisma');

const DEFAULT_ROLES = [
    { name: 'ADMIN', description: 'Giám đốc / Quản trị viên' },
    { name: 'MANAGER', description: 'Quản lý cửa hàng' },
    { name: 'CASHIER', description: 'Thu ngân' },
];
const DEFAULT_ROLE_PASSWORD = '12456';

async function seedRolesAndUsers() {
    for (const r of DEFAULT_ROLES) {
        await prisma.role.upsert({
            where: { name: r.name },
            update: {},
            create: r,
        });
    }

    const roles = await prisma.role.findMany({
        select: { id: true, name: true, description: true },
        orderBy: { id: 'asc' },
    });
    const roleMap = new Map(roles.map((r) => [r.name, r.id]));

    const defaultPasswordHash = await bcrypt.hash(DEFAULT_ROLE_PASSWORD, 12);
    const defaultUsers = roles.map((r) => ({
        username: r.name,
        passwordHash: defaultPasswordHash,
        fullName: r.description || r.name,
        roleId: r.id,
    }));
    const createdDefaults = await prisma.user.createMany({
        data: defaultUsers,
        skipDuplicates: true,
    });
    console.log(
        `Created ${createdDefaults.count}/${defaultUsers.length} role seed accounts (${roles.map((r) => r.name).join(', ')})`
    );

    const hasSeedEnv = process.env.SEED_USERNAME !== undefined || process.env.SEED_PASSWORD !== undefined;
    if (!hasSeedEnv) return;

    const username = process.env.SEED_USERNAME?.trim();
    const password = process.env.SEED_PASSWORD;
    const role = process.env.SEED_ROLE || 'MANAGER';

    if (!username || username.length > 50 || !password || bcrypt.truncates(password)) {
        throw new Error('Set SEED_USERNAME (up to 50 characters) and SEED_PASSWORD (up to 72 UTF-8 bytes)');
    }
    if (!roleMap.has(role)) {
        throw new Error(`SEED_ROLE must be one of: ${roles.map((r) => r.name).join(', ')}`);
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await prisma.user.createMany({
        data: [{ username, passwordHash, roleId: roleMap.get(role) }],
        skipDuplicates: true,
    });
    console.log(result.count === 1 ? 'Seed account created' : 'Seed account already exists');
}

seedRolesAndUsers()
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
