require('dotenv').config();
const app = require('./app');
require('./jobs/expiryWorker');
require('./jobs/tokenCleanupWorker');
require('./jobs/vietqrExpiryWorker');

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server on ${PORT}`));
