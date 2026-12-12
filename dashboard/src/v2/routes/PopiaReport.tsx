import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { useParams } from 'react-router-dom';
import { getPopiaReport, type PopiaReport as Report } from '../lib/compliance';
import { NAVY, ACCENT, TEXT, MUTED, BORDER, OFFWHITE, PRINT_CSS, PrintButton, formatReportDate } from './reportTheme';

const STATUS_COLOR: Record<string, string> = { met: '#10B981', partial: '#D97706', gap: '#DC2626' };
const STATUS_LABEL: Record<string, string> = { met: 'Met', partial: 'Partial', gap: 'Gap' };
const eyebrow: CSSProperties = { fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.09em', color: MUTED };

function postureColor(p: string): string { return p === 'Strong' ? '#10B981' : p === 'Reasonable' ? '#D97706' : '#DC2626'; }

function Stat({ label, value, color }: { label: string; value: string | number; color: string }) {
  return (
    <div style={{ flex: 1, border: `1px solid ${BORDER}`, borderRadius: 8, padding: '12px 14px' }}>
      <div style={{ fontSize: 19, fontWeight: 700, color }}>{value}</div>
      <div style={{ fontSize: 9, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', color: MUTED, marginTop: 2 }}>{label}</div>
    </div>
  );
}

export function PopiaReport() {
  const { companyId = '' } = useParams<{ companyId: string }>();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');

  // `live` per effect run discards a superseded response so a stale companyId's
  // report can never render under another client's document (M10).
  useEffect(() => {
    let live = true;
    getPopiaReport(companyId)
      .then((r) => { if (live) setReport(r); })
      .catch(() => { if (live) setError('Could not load report'); });
    return () => { live = false; };
  }, [companyId]);

  if (error) return <p role="alert" style={{ padding: 24, color: '#b91c1c' }}>{error}</p>;
  if (!report) return <p style={{ padding: 24 }}>Loading…</p>;

  return (
    <div style={{ background: '#DDE3EA', minHeight: '100vh', padding: '24px 0', fontFamily: "'Inter', sans-serif" }}>
      <style>{`
        ${PRINT_CSS}
        .gl-ctable { border-collapse: collapse; width: 100%; }
        .gl-ctable thead tr { background: ${NAVY}; color: #fff; }
        .gl-ctable thead th { padding: 10px 14px; font-size: 10px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; text-align: left; }
        .gl-ctable tbody td { padding: 12px 14px; border-bottom: 1px solid ${BORDER}; vertical-align: top; }
        .gl-ctable tbody tr:nth-child(even) { background: #FAFBFC; }
      `}</style>
      <div className="gl-desk" style={{ background: '#DDE3EA' }}>
        <div className="gl-no-print" style={{ maxWidth: 820, margin: '0 auto 12px', display: 'flex', justifyContent: 'flex-end' }}>
          <PrintButton />
        </div>
        <div className="gl-page" style={{ background: '#fff', color: TEXT, maxWidth: 820, margin: '0 auto', padding: '56px 60px 52px', borderRadius: 4, boxShadow: '0 4px 24px rgba(0,0,0,0.15)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 26, borderBottom: `2px solid ${NAVY}`, marginBottom: 30 }}>
            <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
              <img src="/greyline-logo.png" alt="Greyline Group" style={{ height: 52, width: 'auto', borderRadius: 8 }} />
              <div>
                <div style={{ fontSize: 20, fontWeight: 700, letterSpacing: '-0.01em', color: NAVY }}>Greyline Group</div>
                <div style={{ fontSize: 13, fontStyle: 'italic', color: MUTED, marginTop: 2 }}>Your IT team, handled.</div>
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: ACCENT }}>Compliance</div>
              <div style={{ fontSize: 21, fontWeight: 700, color: NAVY, marginTop: 3 }}>POPIA Safeguards Report</div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 26 }}>
            <div><div style={eyebrow}>Prepared For</div><div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{report.company}</div></div>
            <div><div style={eyebrow}>Report Date</div><div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{formatReportDate(report.generatedAt)}</div></div>
          </div>

          <div style={{ background: OFFWHITE, borderLeft: `3px solid ${ACCENT}`, borderRadius: '0 6px 6px 0', padding: '16px 20px', fontSize: 13.5, lineHeight: 1.7, color: '#374151', marginBottom: 26 }}>
            This report maps {report.company}&rsquo;s current security safeguards against the &ldquo;appropriate, reasonable technical and organisational measures&rdquo;
            expected under Section 19 of South Africa&rsquo;s Protection of Personal Information Act. Each control is assessed as Met, Partial, or a Gap, with the evidence and a recommended action.
          </div>

          <div style={{ display: 'flex', gap: 10, marginBottom: 30 }}>
            <Stat label="Overall Posture" value={report.posture} color={postureColor(report.posture)} />
            <Stat label="Met" value={report.tally.met} color="#10B981" />
            <Stat label="Partial" value={report.tally.partial} color="#D97706" />
            <Stat label="Gaps" value={report.tally.gap} color="#DC2626" />
          </div>

          <div style={{ ...eyebrow, marginBottom: 10 }}>Controls &amp; Section 19 Basis</div>
          <table className="gl-ctable">
            <thead><tr><th style={{ width: 150 }}>Control</th><th style={{ width: 74 }}>Status</th><th>Evidence &amp; Recommendation</th></tr></thead>
            <tbody>
              {report.controls.map((c, i) => (
                <tr key={i}>
                  <td>
                    <div style={{ fontSize: 12, fontWeight: 600, color: NAVY }}>{c.area}</div>
                    <div style={{ fontSize: 9.5, color: MUTED, marginTop: 3 }}>{c.popiaBasis} · {c.source}</div>
                  </td>
                  <td><span style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: STATUS_COLOR[c.status] || MUTED }}>{STATUS_LABEL[c.status] || c.status}</span></td>
                  <td>
                    <div style={{ fontSize: 12, color: TEXT }}>{c.evidence}</div>
                    <div style={{ fontSize: 11, color: MUTED, marginTop: 3 }}>Recommended: {c.recommendation}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div style={{ borderTop: `1px solid ${BORDER}`, paddingTop: 18, marginTop: 34, fontSize: 10, color: MUTED, lineHeight: 1.6 }}>
            <strong style={{ color: NAVY }}>Important:</strong> This is a security-posture assessment mapped to Section 19 safeguards under the Protection of Personal Information Act. It is
            <strong> not a legal compliance certification</strong> and does not constitute legal advice. Attested controls reflect confirmation by Greyline
            {report.attestedBy ? ` (${report.attestedBy})` : ''} and are the client&rsquo;s responsibility to maintain.
          </div>
          <div style={{ marginTop: 12, display: 'flex', justifyContent: 'space-between', fontSize: 11, color: MUTED }}>
            <div><span style={{ fontWeight: 600, color: NAVY }}>Greyline Group</span>&nbsp;&nbsp;&middot;&nbsp;&nbsp;www.example.com&nbsp;&nbsp;&middot;&nbsp;&nbsp;admin@example.com</div>
            <div>Confidential to {report.company}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
