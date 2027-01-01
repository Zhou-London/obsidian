import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startOpenBoardServer, type OpenBoardServerHandle } from 'open-board/server';
import { createVaultStudyExtension } from './extension.js';
import { validateVaultRoot } from './vault.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface StartVaultStudioServerOptions {
  vaultRoot?: string;
  dataDir?: string;
  host?: string;
  port?: number;
  webDistDir?: string;
  promptsDir?: string;
}

function resolveDefaultVaultRoot(): string {
  if (process.env.VAULT_ROOT?.trim()) {
    return path.resolve(process.env.VAULT_ROOT.trim());
  }
  // Compiled layout: <vaultRoot>/.ops/studio/dist/server -> <vaultRoot>
  return path.resolve(__dirname, '../../../..');
}

function resolveDefaultVaultDataDir(): string {
  const envDir = process.env.VAULT_STUDIO_DATA_DIR?.trim() || process.env.OPEN_BOARD_DATA_DIR?.trim();
  return envDir ? path.resolve(envDir) : path.join(os.homedir(), '.vault-studio');
}

function resolveDefaultVaultWebDistDir(): string {
  if (process.env.VAULT_STUDIO_WEB_DIST?.trim()) {
    return path.resolve(process.env.VAULT_STUDIO_WEB_DIST.trim());
  }
  return path.resolve(__dirname, '../web');
}

export async function startVaultStudioServer(
  options: StartVaultStudioServerOptions = {},
): Promise<OpenBoardServerHandle & { vaultRoot: string }> {
  const candidateRoot = options.vaultRoot ? path.resolve(options.vaultRoot) : resolveDefaultVaultRoot();
  const validation = await validateVaultRoot(candidateRoot);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const vaultRoot = validation.resolvedPath;
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveDefaultVaultDataDir();
  const host = options.host ?? process.env.VAULT_STUDIO_HOST ?? '127.0.0.1';
  const port = options.port ?? Number(process.env.VAULT_STUDIO_PORT || 4460);
  const webDistDir = options.webDistDir
    ? path.resolve(options.webDistDir)
    : resolveDefaultVaultWebDistDir();

  const handle = await startOpenBoardServer({
    appName: 'vault-studio',
    dataDir,
    host,
    port,
    webDistDir,
    extensions: [createVaultStudyExtension(vaultRoot, { promptsDir: options.promptsDir })],
  });

  return {
    ...handle,
    vaultRoot,
  };
}

export { createVaultStudyExtension, makeVaultBoardId } from './extension.js';
export { VaultService, validateVaultRoot } from './vault.js';
export {
  buildReviewObservePrompt,
  buildVaultIntentPrompt,
  buildVaultSystemContextPrompt,
  createVaultPromptLoader,
  type NodePromptContext,
} from './prompts.js';
