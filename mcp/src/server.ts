import { buildApp } from './app.js';
import { cleanupExpired } from './db.js';

const { app, services } = buildApp();
const { config, db } = services;

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`ryni-mcp listening on :${config.port} (${config.publicUrl.href})`);
});

server.keepAliveTimeout = 65_000;

const cleanup = setInterval(() => {
  try {
    cleanupExpired(db, config.auditRetentionDays);
  } catch (error) {
    console.error('[cleanup] failed:', error);
  }
}, 60 * 60 * 1000);
cleanup.unref();

function shutdown(signal: string): void {
  console.log(`ryni-mcp: ${signal}, shutting down`);
  clearInterval(cleanup);
  server.close(() => {
    try {
      db.close();
    } catch {
      /* already closed */
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
