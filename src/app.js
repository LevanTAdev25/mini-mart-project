const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const swaggerUi = require('swagger-ui-express');
const swaggerJsdoc = require('swagger-jsdoc');
const errorHandler = require('./middlewares/errorHandler');

const app = express();
app.use(helmet(), cors(), express.json(), morgan('dev'));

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

app.use('/api/auth', require('./modules/auth/auth.routes'));
app.use('/api/users', require('./modules/users/user.routes'));
app.use('/api/products', require('./modules/products/product.routes'));
app.use('/api/inventory', require('./modules/inventory/inventory.routes'));
app.use('/api/pos', require('./modules/pos/pos.routes'));
app.use('/api/orders', require('./modules/orders/order.routes'));
app.use('/api/shifts', require('./modules/shift/shift.routes'));
app.use('/api/reports', require('./modules/reports/report.routes'));

app.use('/api', (req, res) => res.status(404).json({ message: 'Không tìm thấy đường dẫn API.' }));
app.use(errorHandler);
module.exports = app;
