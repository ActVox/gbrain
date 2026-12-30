// ActVox fork: a chart that the server draws as SVG. theme/pages.css scales it to
// the width and gives it the colors of the theme.
import { useEffect, useState } from 'react';
import { api } from '../api';

// A line with one point draws nothing. Then the point itself is the chart.
const ONE_POINT = /<polyline points="([\d.]+),([\d.]+)"[^>]*\/>/;

export function Chart({ type, label, asList = false }: { type: string; label: string; asList?: boolean }) {
  const [markup, setMarkup] = useState(''); const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api.calibrationChart(type).then(svg => { if (active) setMarkup(svg); })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : 'The chart is unavailable.'); });
    return () => { active = false; };
  }, [type]);
  if (error) return <p role="alert" className="error-text">{label}: {error}</p>;
  if (!markup) return <p className="muted">Loading…</p>;
  if (asList || markup.includes('aria-label="Empty chart"')) return <ChartAsList markup={markup} />;
  // The server escapes every string in the SVG (escapeXml), and the route needs an owner session.
  return <div className="chart" dangerouslySetInnerHTML={{ __html: markup.replace(ONE_POINT, '<circle cx="$1" cy="$2" r="6"/>') }} />;
}

/** Some server charts are only lines of text. On a phone an SVG makes that text too small to read, so it becomes a list. */
function ChartAsList({ markup }: { markup: string }) {
  const texts = [...new DOMParser().parseFromString(markup, 'image/svg+xml').querySelectorAll('text')];
  const rows = texts.flatMap((text, index) => text.getAttribute('font-size') === '13' ? [{ claim: text.textContent ?? '', meta: texts[index + 1]?.textContent ?? '' }] : []);
  if (!rows.length) return <p className="empty">{texts[0]?.textContent}</p>;
  return <ul className="rows">{rows.map(row => <li key={row.claim} className="row"><span className="row-name">{row.claim}</span><span className="row-meta">{row.meta}</span></li>)}</ul>;
}
