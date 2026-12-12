function diffFindings(previous, current) {
  const prevByFp = new Map(previous.map((p) => [p.fingerprint, p]));
  const currFps = new Set(current.map((c) => c.fingerprint));
  const carried = new Map();
  const newFingerprints = new Set();
  for (const f of current) {
    const prev = prevByFp.get(f.fingerprint);
    if (prev) carried.set(f.fingerprint, { status: prev.status, firstSeenAt: prev.firstSeenAt, severity: prev.severity });
    else newFingerprints.add(f.fingerprint);
  }
  const resolvedFingerprints = previous.filter((p) => !currFps.has(p.fingerprint)).map((p) => p.fingerprint);
  return { carried, newFingerprints, resolvedFingerprints };
}

module.exports = { diffFindings };
