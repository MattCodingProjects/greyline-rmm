import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { useParams } from 'react-router-dom';
import { getIrReport, type IrReport as Report } from '../lib/ir';
import { NAVY, ACCENT, TEXT, MUTED, BORDER, OFFWHITE, PRINT_CSS, PrintButton, formatReportDate } from './reportTheme';

const eyebrow: CSSProperties = { fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.09em', color: MUTED };

// Rounding to whole hours/days can make Target and Actual render identically while
// Status still says "Exceeded" (e.g. 240 vs 250 minutes both showing "T+4 hours").
// Fall back to the finer unit whenever the value isn't an exact multiple.
function formatOffset(minutes: number): string {
  if (minutes >= 1440) {
    const days = Math.floor(minutes / 1440);
    const restMin = minutes % 1440;
    if (restMin === 0) return `T+${days} day${days === 1 ? '' : 's'}`;
    const hours = Math.round(restMin / 60);
    return `T+${days} day${days === 1 ? '' : 's'} ${hours} hr`;
  }
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const restMin = minutes % 60;
    if (restMin === 0) return `T+${hours} hr`;
    return `T+${hours} hr ${restMin} min`;
  }
  return `T+${minutes} min`;
}

function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function PostIncidentReport() {
  const { runbookId = '' } = useParams<{ runbookId: string }>();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');

  // `live` per effect run discards a superseded response (M10 stale-fetch race).
  useEffect(() => {
    let live = true;
    getIrReport(runbookId)
      .then((r) => { if (live) setReport(r); })
      .catch(() => { if (live) setError('Could not load report'); });
    return () => { live = false; };
  }, [runbookId]);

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
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: ACCENT }}>Incident Response</div>
              <div style={{ fontSize: 21, fontWeight: 700, color: NAVY, marginTop: 3 }}>Post-Incident Report</div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 26 }}>
            <div><div style={eyebrow}>Prepared For</div><div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{report.company}</div></div>
            <div><div style={eyebrow}>Report Date</div><div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{formatReportDate(report.generatedAt)}</div></div>
          </div>

          <div style={{ background: OFFWHITE, borderLeft: `3px solid ${ACCENT}`, borderRadius: '0 6px 6px 0', padding: '16px 20px', fontSize: 13.5, lineHeight: 1.7, color: '#374151', marginBottom: 26 }}>
            This report records the detection, containment, and recovery of the incident below, with the actual response timeline and the actions taken by Greyline.
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 26 }}>
            <div><div style={eyebrow}>Incident</div><div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{report.incident.title}</div></div>
            <div><div style={eyebrow}>Severity</div><div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{report.incident.severity}</div></div>
            <div><div style={eyebrow}>Detected At</div><div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{formatDateTime(report.detectionAt)}</div></div>
            <div><div style={eyebrow}>Response Completed</div><div style={{ fontSize: 14, fontWeight: 500, marginTop: 3 }}>{formatDateTime(report.completedAt)}</div></div>
          </div>

          <div style={{ ...eyebrow, marginBottom: 10 }}>Response Timeline</div>
          <table className="gl-ctable" style={{ marginBottom: 26 }}>
            <thead><tr><th>Phase</th><th style={{ width: 100 }}>Target</th><th style={{ width: 100 }}>Actual</th><th style={{ width: 110 }}>Status</th></tr></thead>
            <tbody>
              {report.timeline.map((t, i) => (
                <tr key={i}>
                  <td style={{ fontSize: 12, fontWeight: 600, color: NAVY }}>{t.title}</td>
                  <td style={{ fontSize: 12, color: TEXT }}>{formatOffset(t.targetOffsetMinutes)}</td>
                  <td style={{ fontSize: 12, color: t.applicable && t.actualOffsetMinutes !== null ? TEXT : MUTED }}>
                    {!t.applicable
                      ? 'Not applicable'
                      : t.actualOffsetMinutes === null
                        ? 'No time recorded'
                        : formatOffset(t.actualOffsetMinutes)}
                  </td>
                  <td style={{ fontSize: 11, fontWeight: 700 }}>
                    {t.applicable && t.actualOffsetMinutes !== null
                      ? (
                        <span style={{ color: t.actualOffsetMinutes <= t.targetOffsetMinutes ? '#10B981' : '#D97706' }}>
                          {t.actualOffsetMinutes <= t.targetOffsetMinutes ? 'Met target' : 'Exceeded'}
                        </span>
                      )
                      : <span style={{ color: MUTED }}>-</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div style={{ ...eyebrow, marginBottom: 10 }}>What Happened</div>
          <div style={{ fontSize: 13, lineHeight: 1.7, color: TEXT, marginBottom: 26 }}>
            {report.narrative ? report.narrative : <span style={{ color: MUTED, fontStyle: 'italic' }}>Narrative pending operator approval.</span>}
          </div>

          <div style={{ ...eyebrow, marginBottom: 10 }}>Actions Taken</div>
          <table className="gl-ctable" style={{ marginBottom: 26 }}>
            <thead><tr><th>Step</th><th style={{ width: 90 }}>Status</th><th style={{ width: 120 }}>Actor</th><th style={{ width: 150 }}>Time</th></tr></thead>
            <tbody>
              {report.phases.flatMap((phase, pi) => phase.steps.map((s, si) => (
                <tr key={`${pi}-${si}`}>
                  <td style={{ fontSize: 12, color: TEXT }}>
                    <div style={{ fontWeight: 600, color: NAVY }}>{s.title}</div>
                    {s.status === 'skipped' && (
                      <div style={{ fontSize: 11, color: MUTED, fontStyle: 'italic', marginTop: 3 }}>Skipped: {s.note}</div>
                    )}
                  </td>
                  <td style={{ fontSize: 11, color: TEXT }}>{s.status}</td>
                  <td style={{ fontSize: 11, color: TEXT }}>{s.actor || '-'}</td>
                  <td style={{ fontSize: 11, color: TEXT }}>{s.at ? formatDateTime(s.at) : '-'}</td>
                </tr>
              )))}
            </tbody>
          </table>

          <div style={{ ...eyebrow, marginBottom: 10 }}>Correlated Signals</div>
          <table className="gl-ctable" style={{ marginBottom: 26 }}>
            <thead><tr><th>Kind</th><th>Title</th><th style={{ width: 150 }}>Time</th></tr></thead>
            <tbody>
              {report.signals.filter(sig => !sig.missing).map((sig, i) => (
                <tr key={i}>
                  <td style={{ fontSize: 11, color: TEXT }}>{sig.kind}</td>
                  <td style={{ fontSize: 12, color: TEXT }}>{sig.title}</td>
                  <td style={{ fontSize: 11, color: TEXT }}>{sig.occurredAt ? formatDateTime(sig.occurredAt) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {report.recommendations && (
            <>
              <div style={{ ...eyebrow, marginBottom: 10 }}>Recommendations</div>
              <div style={{ fontSize: 13, lineHeight: 1.7, color: TEXT, marginBottom: 26 }}>{report.recommendations}</div>
            </>
          )}

          {report.popia && (
            <div style={{ background: OFFWHITE, borderLeft: `3px solid ${ACCENT}`, borderRadius: '0 6px 6px 0', padding: '16px 20px', marginBottom: 26 }}>
              <div style={{ ...eyebrow, marginBottom: 8 }}>POPIA Notification Guidance</div>
              <div style={{ fontSize: 13, lineHeight: 1.7, color: '#374151' }}>{report.popia.guidance}</div>
            </div>
          )}

          <div style={{ borderTop: `1px solid ${BORDER}`, paddingTop: 18, marginTop: 34, fontSize: 10, color: MUTED, lineHeight: 1.6 }}>
            Generated {formatDateTime(report.generatedAt)}. This report is an operational record of Greyline&rsquo;s incident response. It is not a forensic certification and not <span>legal advice</span>.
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
