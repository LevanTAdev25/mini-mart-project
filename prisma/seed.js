const bcrypt = require('bcryptjs');
const prisma = require('../src/config/prisma');

async function seedAccount(username, password, role, label) {
    if (!username || username.length > 50 || !password || bcrypt.truncates(password)) {
        throw new Error(`Invalid credentials for ${label} (username up to 50 chars, password up to 72 UTF-8 bytes)`);
    }
    if (!['ADMIN', 'MANAGER', 'CASHIER'].includes(role)) {
        throw new Error(`Invalid role for ${label}: must be ADMIN, MANAGER, or CASHIER`);
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await prisma.user.createMany({
        data: [{ username, passwordHash, role }],
        skipDuplicates: true,
    });
    console.log(result.count === 1 ? `${label} account created (${username})` : `${label} account already exists (${username})`);
}

async function seedUser() {
    // shortcut: default password '123456' is for local dev only, override via SEED_ADMIN_PASSWORD in shared envs.
    const adminUsername = process.env.SEED_ADMIN_USERNAME?.trim() || 'admin';
    const adminPassword = process.env.SEED_ADMIN_PASSWORD || '123456';
    await seedAccount(adminUsername, adminPassword, 'ADMIN', 'Admin');

    const username = process.env.SEED_USERNAME?.trim();
    const password = process.env.SEED_PASSWORD;
    if (username || password) {
        const role = process.env.SEED_ROLE || 'MANAGER';
        await seedAccount(username, password, role, 'Seed');
    }
}

seedUser()
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
