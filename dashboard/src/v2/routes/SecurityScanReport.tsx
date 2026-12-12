import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { useParams } from 'react-router-dom';
import { getReport, type SecurityReport } from '../lib/securityFindings';
import { SEV_PRINT_HEX as SEV } from '../lib/severity';
import { NAVY, ACCENT, TEXT, MUTED, BORDER, OFFWHITE, PRINT_CSS, PrintButton, formatReportDate } from './reportTheme';

const GREEN = '#10B981';
const SEV_RANK: Record<string, number> = { CRITICAL: 3, WARNING: 2, INFO: 1 };
const STATUS_LABEL: Record<string, string> = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', ignored: 'Ignored' };

const eyebrow: CSSProperties = { fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.09em', color: MUTED };

function riskColor(level: string): string {
  const l = level.toUpperCase();
  return l === 'HIGH' ? SEV.CRITICAL : l === 'MEDIUM' ? SEV.WARNING : GREEN;
}

function Stat({ label, value, color }: { label: string; value: string | number; color: string }) {
  return (
    <div style={{ flex: 1, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '12px 14px' }}>
      <div style={{ fontSize: 19, fontWeight: 700, color }}>{value}</div>
      <div style={{ fontSize: 9, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: MUTED, marginTop: 2 }}>{label}</div>
    </div>
  );
}

export function SecurityScanReport() {
  const { id = '' } = useParams<{ id: string }>();
  const [report, setReport] = useState<SecurityReport | null>(null);
  const [error, setError] = useState('');

  // `live` per effect run discards a superseded response (M10 stale-fetch race).
  useEffect(() => {
    let live = true;
    getReport(id)
      .then((r) => { if (live) setReport(r); })
      .catch(() => { if (live) setError('Could not load report'); });
    return () => { live = false; };
  }, [id]);

  if (error) return <p role="alert" style={{ padding: 24, color: '#b91c1c' }}>{error}</p>;
  if (!report) return <p style={{ padding: 24 }}>Loading…</p>;

  const findings = [...report.findings].sort(
    (a, b) => (Number(b.isNew) - Number(a.isNew)) || ((SEV_RANK[b.severity] || 0) - (SEV_RANK[a.severity] || 0)),
  );

  return (
    <div style={{ background: '#DDE3EA', minHeight: '100vh', padding: '24px 0', fontFamily: "'Inter', sans-serif" }}>
      <style>{`
        ${PRINT_CSS}
        .gl-ftable { border-collapse: collapse; width: 100%; }
        .gl-ftable thead tr { background: ${NAVY}; color: #fff; }
        .gl-ftable thead th { padding: 10px 14px; font-size: 10px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; text-align: left; }
        .gl-ftable tbody td { padding: 12px 14px; border-bottom: 1px solid ${BORDER}; vertical-align: top; }
        .gl-ftable tbody tr:nth-child(even) { background: #FAFBFC; }
      `}</style>

      <div className="gl-desk" style={{ background: '#DDE3EA' }}>
        <div className="gl-no-print" style={{ maxWidth: 800, margin: '0 auto 12px', display: 'flex', justifyContent: 'flex-end' }}>
          <PrintButton />
        </div>

        <div
          className="gl-page"
          style={{ background: '#fff', color: TEXT, maxWidth: 800, margin: '0 auto', padding: '56px 60px 52px', borderRadius: 4, boxShadow: '0 4px 24px rgba(0,0,0,0.15)' }}
        >
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 26, borderBottom: `2px solid ${NAVY}`, marginBottom: 30 }}>
            <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
              <img src="/greyline-logo.png" alt="Greyline Group" style={{ height: 52, width: 'auto', borderRadius: 8 }} />
              <div>
                <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em', color: NAVY }}>Greyline Group</div>
                <div style={{ fontSize: 13, fontStyle: 'italic', color: MUTED, marginTop: 2 }}>Your IT team, handled.</div>
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: ACCENT }}>Cybersecurity</div>
              <div style={{ fontSize: 21, fontWeight: 700, color: NAVY, marginTop: 3 }}>Security Posture Report</div>
            </div>
          </div>

          {/* Meta */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 26 }}>
            <div>
              <div style={eyebrow}>Prepared For</div>
              <div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{report.company}</div>
            </div>
            <div>
              <div style={eyebrow}>Report Date</div>
              <div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>
                {formatReportDate(report.scannedAt)}
              </div>
            </div>
          </div>

          {/* Intro callout */}
          <div style={{ background: OFFWHITE, borderLeft: `3px solid ${ACCENT}`, borderRadius: '0 6px 6px 0', padding: '16px 20px', fontSize: 13.5, lineHeight: 1.7, color: '#374151', marginBottom: 26 }}>
            This report summarises the current security posture of {report.company}&rsquo;s environment as assessed by Greyline Group.
            It lists the risks identified across {report.deviceCount} device{report.deviceCount === 1 ? '' : 's'}, prioritised by severity,
            with a recommended action for each, provided as part of Greyline&rsquo;s managed security service.
          </div>

          {/* Risk summary */}
          <div style={{ display: 'flex', gap: 10, marginBottom: 30 }}>
            <Stat label="Overall Risk" value={report.riskLevel} color={riskColor(report.riskLevel)} />
            <Stat label="Critical" value={report.counts.critical} color={SEV.CRITICAL} />
            <Stat label="Warning" value={report.counts.warning} color={SEV.WARNING} />
            <Stat label="New This Scan" value={report.newCount} color={NAVY} />
            <Stat label="Resolved" value={report.resolvedCount} color={GREEN} />
          </div>

          {/* Findings */}
          <div style={{ ...eyebrow, marginBottom: 10 }}>Findings &amp; Recommendations</div>
          <table className="gl-ftable">
            <thead>
              <tr>
                <th style={{ width: 96 }}>Severity</th>
                <th>Finding &amp; Recommendation</th>
                <th style={{ width: 120 }}>Device</th>
                <th style={{ width: 92 }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {findings.map((f, i) => (
                <tr key={i}>
                  <td>
                    <span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: SEV[f.severity] || MUTED }}>{f.severity}</span>
                    {f.isNew && <div style={{ fontSize: 8, fontWeight: 700, letterSpacing: '0.06em', color: ACCENT, marginTop: 3 }}>NEW</div>}
                  </td>
                  <td>
                    <div style={{ fontSize: 13, fontWeight: 600, color: NAVY }}>{f.title}</div>
                    <div style={{ fontSize: 11.5, color: MUTED, marginTop: 3, lineHeight: 1.5 }}>{f.recommendation}</div>
                  </td>
                  <td style={{ fontSize: 11.5, color: MUTED, fontVariantNumeric: 'tabular-nums' }}>{f.deviceIp || '-'}</td>
                  <td style={{ fontSize: 11, color: TEXT }}>{STATUS_LABEL[f.status] || f.status}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Footer */}
          <div style={{ borderTop: `1px solid ${BORDER}`, paddingTop: 18, marginTop: 34, display: 'flex', justifyContent: 'space-between', fontSize: 11, color: MUTED }}>
            <div>
              <span style={{ fontWeight: 600, color: NAVY }}>Greyline Group</span>
              &nbsp;&nbsp;&middot;&nbsp;&nbsp;www.example.com&nbsp;&nbsp;&middot;&nbsp;&nbsp;admin@example.com
            </div>
            <div>Confidential to {report.company}</div>
          </div>
          <div style={{ fontSize: 9, color: '#9aa3af', marginTop: 8 }}>
            Supports POPIA operator security obligations. This document is confidential and intended solely for the named client.
          </div>
        </div>
      </div>
    </div>
  );
}
