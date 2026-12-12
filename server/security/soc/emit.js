// Late-bound Socket.IO handle for SOC incident fan-out. index.js calls setIo(io)
// once at boot; everything else (correlate/assess/routes) emits through here so
// no module needs io threaded through its signature (and tests, which never call
// setIo, silently no-op). Company-scoped: uses socketEmit.emitForCompany.
const socketEmit = require('../../socketEmit.js');

let _io = null;
function setIo(io) { _io = io; }
function emitIncident(event, companyId, payload) {
  if (!_io) return;
  try { socketEmit.emitForCompany(_io, event, companyId, payload); }
  catch (e) { console.warn('[soc] emit failed:', e?.message); }
}
module.exports = { setIo, emitIncident };
