import { createApp } from './presentation/app.js';
import { loadConfig } from './infrastructure/config.js';
import { compose, createPool } from './composition.js';
const config = loadConfig();
const pool = createPool(config);
try {
  await pool.query('SELECT 1');
} catch {
  await pool.end();
  throw new Error('Não foi possível conectar ao PostgreSQL.');
}
const { app } = createApp(compose(config, pool), config);
const server = app.listen(config.PORT, () =>
  console.info(JSON.stringify({ event: 'server_started', port: config.PORT })),
);
let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => process.exit(1), 15000);
  deadline.unref();
  server.close(() => {
    void pool
      .end()
      .then(() => {
        clearTimeout(deadline);
        process.exit(0);
      })
      .catch(() => process.exit(1));
  });
  server.closeIdleConnections();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
server.on('error', () => {
  console.error(JSON.stringify({ event: 'server_error' }));
  void pool.end().finally(() => process.exit(1));
});
