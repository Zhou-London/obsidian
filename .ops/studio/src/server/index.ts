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

export function resolveDefaultVaultRoot(): string {
  if (process.env.VAULT_ROOT && process.env.VAULT_ROOT.trim()) {
    return path.resolve(process.env.VAULT_ROOT.trim());
  }
  // <vaultRoot>/.ops/studio/dist/server -> <vaultRoot>
  return path.resolve(__dirname, '../../../..');
}

export function resolveDefaultVaultDataDir(): string {
  if (process.env.VAULT_STUDIO_DATA_DIR && process.env.VAULT_STUDIO_DATA_DIR.trim()) {
    return path.resolve(process.env.VAULT_STUDIO_DATA_DIR.trim());
  }
  if (process.env.OPEN_BOARD_DATA_DIR && process.env.OPEN_BOARD_DATA_DIR.trim()) {
    return path.resolve(process.env.OPEN_BOARD_DATA_DIR.trim());
  }
  return path.join(os.homedir(), '.vault-studio');
}

export function resolveDefaultVaultWebDistDir(): string {
  if (process.env.VAULT_STUDIO_WEB_DIST && process.env.VAULT_STUDIO_WEB_DIST.trim()) {
    return path.resolve(process.env.VAULT_STUDIO_WEB_DIST.trim());
  }
  // dist/server -> dist/web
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

export {
  VAULT_BOARD_PREFIX,
  VAULT_PLUGIN_ID,
  createVaultStudyExtension,
  makeVaultBoardId,
  parseVaultBoardId,
} from './extension.js';
export {
  VaultService,
  assertPathInside,
  decodeBase64Png,
  splitNotePreservingScaffold,
  stripFrontmatterAndNav,
  validateVaultRoot,
  type VaultRootValidationResult,
  type VaultServiceOptions,
  type VaultctlRunner,
} from './vault.js';
export {
  buildReviewObservePrompt,
  buildVaultIntentPrompt,
  buildVaultSystemContextPrompt,
  createVaultPromptLoader,
  masteryLevelLabel,
  type NodePromptContext,
} from './prompts.js';
