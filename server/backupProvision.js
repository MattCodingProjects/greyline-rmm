// SP-1 client-backup provisioning (pure logic + orchestration). The CLI
// (scripts/provision-backup.js) injects real deps; this module is dependency-free
// so it is fully unit-testable without restic, the DB, or the network.

function buildRepoUrl(endpoint, bucket) {
  return `s3:https://${endpoint}/${bucket}`;
}

function mergeSecrets(existing, clientId, creds) {
  return { ...(existing || {}), [clientId]: creds };
}

// B1: the r2-details file holds plaintext R2 keys + the restic password. Refuse to read
// it if anyone but the owner can (group/world read bit set) — a 0o644 temp file left in
// /tmp would otherwise leak the credentials to every local account.
function isInsecureFileMode(mode) {
  return (mode & 0o077) !== 0;
}

// restic init is idempotent for our purposes: an already-initialized repo is success.
function resticInitIsSuccess(result) {
  if ((result?.exitCode || 0) === 0) return true;
  const s = (result?.stderr || '').toLowerCase();
  return s.includes('already initialized') || s.includes('config file already exists');
}

/**
 * Provision one client's backups. deps:
 *   clientExists(clientId) -> bool
 *   runRestic(argv, env)   -> {exitCode, stderr?}
 *   readSecrets()          -> object (BACKUP_SECRETS_FILE contents, {} if absent)
 *   writeSecrets(object)   -> void (atomic write, 0600)
 *   patchProfile(clientId, profile) -> void (authenticated PATCH to the running server)
 * Returns {repoUrl, endpoint, bucket}. Throws (changing nothing) on any failure.
 */
async function provisionClientBackup({ clientId, r2, paths, deps }) {
  if (!clientId || typeof clientId !== 'string') throw new Error('clientId required');
  if (!deps.clientExists(clientId)) throw new Error(`client ${clientId} not found`);
  const { endpoint, bucket, resticPassword, r2KeyId, r2Secret } = r2 || {};
  if (!endpoint || !bucket || !resticPassword || !r2KeyId || !r2Secret) {
    throw new Error('r2 details incomplete (need endpoint, bucket, resticPassword, r2KeyId, r2Secret)');
  }
  const repoUrl = buildRepoUrl(endpoint, bucket);
  const env = {
    RESTIC_REPOSITORY: repoUrl,
    RESTIC_PASSWORD: resticPassword,
    AWS_ACCESS_KEY_ID: r2KeyId,
    AWS_SECRET_ACCESS_KEY: r2Secret,
  };
  const initRes = await deps.runRestic(['restic', 'init'], env);
  if (!resticInitIsSuccess(initRes)) {
    throw new Error(`restic init failed: ${(initRes?.stderr || 'unknown error').slice(0, 300)}`);
  }
  const secrets = mergeSecrets(await deps.readSecrets(), clientId, { repoUrl, resticPassword, r2KeyId, r2Secret });
  await deps.writeSecrets(secrets);
  await deps.patchProfile(clientId, { enabled: true, level: 'data', paths: paths || [], repoId: clientId });
  return { repoUrl, endpoint, bucket };
}

module.exports = { buildRepoUrl, mergeSecrets, resticInitIsSuccess, provisionClientBackup, isInsecureFileMode };
