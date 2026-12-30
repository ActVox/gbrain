/**
 * v0.36.1.0 (T15 / E6) — Calibration tab.
 *
 * Fetches the active calibration profile + 4 server-rendered SVG charts.
 * Layout: Linear calm clarity (per D23 mockup variant-B) — single column,
 * generous whitespace, ONE big sparkline as hero, then patterns, then
 * domain bars, then abandoned threads.
 *
 * Per D23 — SVG markup comes from the server (image/svg+xml endpoint).
 * Admin SPA renders inside a TrustedSVG wrapper that uses
 * dangerouslySetInnerHTML. XSS posture: server-side escapeXml() on all
 * caller-controlled strings + requireAdmin middleware on the endpoint.
 */

import { useEffect, useState } from 'react';
import { api } from '../api';
import { Chart } from '../components/Chart';
import { CodeBlock } from '../components/Copy';

interface CalibrationProfileSummary {
  holder: string;
  source_id: string;
  generated_at: string;
  published: boolean;
  total_resolved: number;
  brier: number | null;
  accuracy: number | null;
  partial_rate: number | null;
  grade_completion: number;
  pattern_statements: string[];
  active_bias_tags: string[];
  voice_gate_passed: boolean;
  voice_gate_attempts: number;
}

export function CalibrationPage() {
  const [profile, setProfile] = useState<CalibrationProfileSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>('');

  const load = () => {
    setLoading(true); setError('');
    void api
      .calibrationProfile()
      .then(p => {
        setProfile(p);
        setLoading(false);
      })
      .catch(err => {
        setError(err.message ?? 'fetch failed');
        setLoading(false);
      });
  };
  useEffect(load, []);

  const days = profile ? Math.floor((Date.now() - new Date(profile.generated_at).getTime()) / 86_400_000) : 0;
  return (
    <div className="narrow">
      <header className="page-head"><h1 className="page-title">Calibration</h1></header>
      {loading && <p role="status" className="muted">Loading calibration profile…</p>}
      {error && <p role="alert" className="error-text">Could not load the calibration profile. {error} <button type="button" className="btn btn-secondary" onClick={load}>Try again</button></p>}
      {!loading && !error && !profile && <>
        <p className="muted">No calibration profile yet. It needs at least 5 resolved takes. Then run this command on the brain host:</p>
        <CodeBlock text="gbrain dream --phase calibration_profile" label="Copy command" />
      </>}
      {profile && <>
        <p className="data-freshness">
          {profile.holder} · Updated {days === 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`}
          {profile.published && ' · Published'}
          {profile.grade_completion < 0.9 && ` · ${Math.round(profile.grade_completion * 100)}% graded`}
          {!profile.voice_gate_passed && ' · Text from the template'}
        </p>
        <div className="metrics metrics-three" aria-label="Calibration numbers">
          {[
            ['Brier score', profile.brier === null ? '—' : profile.brier.toFixed(2), 'Lower is better'],
            ['Accuracy', profile.accuracy === null ? '—' : `${Math.round(profile.accuracy * 100)}%`, 'Of the resolved takes'],
            ['Resolved takes', profile.total_resolved, 'In this profile'],
          ].map(([label, value, help]) => <div className="metric" key={label}><div className="metric-label">{label}</div><div className="metric-value">{value}</div><p className="metric-help">{help}</p></div>)}
        </div>
        <section className="block"><h2>Brier score over time</h2><Chart type="brier-trend" label="Brier score over time" /></section>
        <section className="block"><h2>Patterns</h2>
          {profile.pattern_statements.length ? <ul className="rows">{profile.pattern_statements.map(text => <li key={text} className="row">{text}</li>)}</ul> : <p className="empty">No active patterns yet.</p>}
          {profile.active_bias_tags.length > 0 && <p className="muted">Active bias tags: {profile.active_bias_tags.join(', ')}</p>}
        </section>
        <section className="block"><h2>Accuracy by domain</h2><Chart type="domain-bars" label="Accuracy by domain" /></section>
        <section className="block"><h2>Takes without a review</h2><Chart type="abandoned-threads" label="Takes without a review" asList /></section>
      </>}
    </div>
  );
}
