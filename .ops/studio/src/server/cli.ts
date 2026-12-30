#!/usr/bin/env node
import { startVaultStudioServer } from './index.js';

function parseArgs(argv: string[]): {
  vaultRoot?: string;
  host?: string;
  port?: number;
  dataDir?: string;
  webDistDir?: string;
  promptsDir?: string;
} {
  const out: {
    vaultRoot?: string;
    host?: string;
    port?: number;
    dataDir?: string;
    webDistDir?: string;
    promptsDir?: string;
  } = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--vault-root' && argv[i + 1]) {
      out.vaultRoot = argv[++i];
    } else if (arg === '--host' && argv[i + 1]) {
      out.host = argv[++i];
    } else if (arg === '--port' && argv[i + 1]) {
      out.port = Number(argv[++i]);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      out.dataDir = argv[++i];
    } else if (arg === '--web-dist' && argv[i + 1]) {
      out.webDistDir = argv[++i];
    } else if (arg === '--prompts-dir' && argv[i + 1]) {
      out.promptsDir = argv[++i];
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const handle = await startVaultStudioServer(args);

console.log(
  `[vault-studio] Listening on http://${handle.host}:${handle.port} (vault: ${handle.vaultRoot}, dataDir: ${handle.dataDir})`,
);

const shutdown = async (signal: string) => {
  console.log(`[vault-studio] Received ${signal}, shutting down...`);
  await handle.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
