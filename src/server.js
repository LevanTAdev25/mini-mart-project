require('dotenv').config();
const app = require('./app');
require('./jobs/expiryWorker');

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server on ${PORT}`));