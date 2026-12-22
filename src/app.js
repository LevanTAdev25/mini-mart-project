const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const swaggerUi = require('swagger-ui-express');
const swaggerJsdoc = require('swagger-jsdoc');
const prisma = require('./config/prisma');
const errorHandler = require('./middlewares/errorHandler');

const app = express();
const allowedOrigins = (process.env.CORS_ORIGIN || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
const corsOptions = allowedOrigins.length > 0 ? { origin: allowedOrigins } : undefined;
app.use(helmet(), cors(corsOptions), express.json(), morgan('dev'));

const swaggerSpec = swaggerJsdoc({
    definition: {
        openapi: '3.0.0',
        info: { title: 'Mini Mart API', version: '1.0.0' },
        security: [{ bearerAuth: [] }],
    },
    failOnErrors: true,
    apis: [__dirname.replaceAll('\\', '/') + '/config/openapi.yaml'],
});
app.get('/', (req, res) => res.redirect('/api-docs/'));
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
app.get('/api-docs.json', (req, res) => res.json(swaggerSpec));

app.get('/health', async (req, res) => {
    try {
        await prisma.$queryRaw`SELECT 1`;
        res.json({ status: 'ok' });
    } catch {
        res.status(503).json({ status: 'error' });
    }
});

app.use('/api/auth', require('./modules/auth/auth.routes'));
app.use('/api/users', require('./modules/users/user.routes'));
app.use('/api/roles', require('./modules/roles/role.routes'));
app.use('/api/products', require('./modules/products/product.routes'));
app.use('/api/inventory', require('./modules/inventory/inventory.routes'));
app.use('/api/pos', require('./modules/pos/pos.routes'));
app.use('/api/payments', require('./modules/payments/payment.routes'));
app.use('/api/orders', require('./modules/orders/order.routes'));
app.use('/api/shifts', require('./modules/shift/shift.routes'));
app.use('/api/reports', require('./modules/reports/report.routes'));

const declaredRoutes = Object.entries(swaggerSpec.paths || {}).map(([template, ops]) => {
    const pattern = '^' + template.replace(/[.*+?^${}()|[\]\\]/g, (m) => (m === '{' || m === '}' ? m : '\\' + m))
        .replace(/\{[^/]+\}/g, '[^/]+') + '$';
    const methods = Object.keys(ops)
        .filter((k) => ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'].includes(k))
        .map((k) => k.toUpperCase());
    if (methods.includes('GET') && !methods.includes('HEAD')) methods.push('HEAD');
    return { regex: new RegExp(pattern), methods };
});

app.use((req, res, next) => {
    const allowed = new Set();
    for (const route of declaredRoutes) {
        if (route.regex.test(req.path)) {
            for (const m of route.methods) allowed.add(m);
        }
    }
    if (allowed.size > 0) {
        res.set('Allow', [...allowed].join(', '));
        return res.status(405).json({ message: 'Phương thức HTTP không được hỗ trợ cho đường dẫn này.' });
    }
    next();
});

app.use('/api', (req, res) => res.status(404).json({ message: 'Không tìm thấy đường dẫn API.' }));
app.use(errorHandler);
module.exports = app;
