const bcrypt = require('bcryptjs');
const prisma = require('../src/config/prisma');

const DEFAULT_ROLES = [
    { name: 'ADMIN', description: 'Giám đốc / Quản trị viên' },
    { name: 'MANAGER', description: 'Quản lý cửa hàng' },
    { name: 'CASHIER', description: 'Thu ngân' },
];

async function seedRolesAndUser() {
    const roleMap = new Map();
    for (const r of DEFAULT_ROLES) {
        const record = await prisma.role.upsert({
            where: { name: r.name },
            update: {},
            create: r,
            select: { id: true, name: true },
        });
        roleMap.set(record.name, record.id);
    }

    const username = process.env.SEED_USERNAME?.trim();
    const password = process.env.SEED_PASSWORD;
    const role = process.env.SEED_ROLE || 'MANAGER';

    if (!username || username.length > 50 || !password || bcrypt.truncates(password)) {
        throw new Error('Set SEED_USERNAME (up to 50 characters) and SEED_PASSWORD (up to 72 UTF-8 bytes)');
    }
    if (!roleMap.has(role)) {
        throw new Error('SEED_ROLE must be ADMIN, MANAGER, or CASHIER');
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await prisma.user.createMany({
        data: [{ username, passwordHash, roleId: roleMap.get(role) }],
        skipDuplicates: true,
    });
    console.log(result.count === 1 ? 'Seed account created' : 'Seed account already exists');
}

seedRolesAndUser()
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
