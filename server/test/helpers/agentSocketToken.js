import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export function issueAgentToken(db, clientId) {
  const { generateAgentToken, hashAgentToken } = require('../../auth.js');
  const token = generateAgentToken();
  db.createAgentToken({ clientId, tokenHash: hashAgentToken(token) });
  return token;
}
