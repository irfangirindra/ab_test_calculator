/* export.js — flatten results for the clipboard, a CSV file, or a standalone
 * HTML report.
 *
 * Everything produced here contains experiment figures, so it is internal
 * material by default. Nothing leaves the browser: downloads use blob URLs and
 * the clipboard write is local.
 */
(function (root) {
  'use strict';

  var COLUMNS = [
    'treatment', 'control', 'scope', 'segment_column', 'segment',
    'metric', 'role', 'metric_kind',
    'n_control', 'n_treatment',
    'converted_control', 'converted_treatment',
    'rate_control', 'rate_treatment',
    'abs_diff', 'rel_lift', 'ci_low', 'ci_high',
    'statistic', 'stat_name', 'df',
    // EXP p_adjusted is a normalized score; the source decision also uses
    // relative confidence intervals. Export model, CI alpha and rule together.
    'p_value', 'p_adjusted', 'correction', 'family_n', 'alpha', 'threshold',
    // significance = raw, significance_adjusted = corrected, verdict = the one
    // the tool actually displayed under the current setting.
    'significance', 'significance_adjusted', 'verdict', 'model', 'ci_alpha', 'decision_rule'
  ];

  function metricByName(config, name) {
    for (var i = 0; i < config.metrics.length; i++) {
      if (config.metrics[i].name === name) return config.metrics[i];
    }
    return { name: name, role: '', kind: '' };
  }

  // Raw numbers, not display strings — these rows land in a spreadsheet.
  function flattenRow(result, trt, scope, segCol, r, metric, alpha) {
    return {
      treatment: trt,
      control: result.config.controlName,
      scope: scope,
      segment_column: segCol || '',
      segment: r.segment == null ? '' : r.segment,
      metric: metric.name,
      role: metric.role || '',
      metric_kind: r.kind,
      n_control: r.nCtrl,
      n_treatment: r.nTrt,
      converted_control: r.convCtrl,
      converted_treatment: r.convTrt,
      rate_control: r.rCtrl,
      rate_treatment: r.rTrt,
      abs_diff: r.absDiff,
      rel_lift: r.liftDefined ? r.lift : '',
      ci_low: r.liftDefined ? r.ciLo : '',
      ci_high: r.liftDefined ? r.ciHi : '',
      statistic: isFinite(r.stat) ? r.stat : '',
      stat_name: r.model || r.kind === 'binary' ? 'z' : 't',
      df: isFinite(r.df) ? r.df : '',
      p_value: r.pVal,
      p_adjusted: r.corrected && isFinite(r.pAdj) ? r.pAdj : '',
      correction: r.corrected ? result.correction.method : 'none',
      family_n: r.corrected ? r.familyN : '',
      alpha: alpha,
      threshold: r.corrected && result.correction.method === 'exp' ? r.threshold : '',
      significance: r.sig,
      significance_adjusted: r.corrected ? r.sigAdj : '',
      verdict: root.AB.analyze.verdictOf(r, result.correction.forVerdict),
      model: r.model || (r.kind === 'binary' ? 'pooled z-test' : 'Welch t-test'),
      ci_alpha: r.ciAlpha || alpha,
      decision_rule: r.monitoring ? 'informational' : r.model ? 'p <= threshold OR relative CI excludes zero' : 'p < alpha'
    };
  }

  function flattenOverall(result) {
    var alpha = result.config.alpha;
    var rows = [];
    result.treatments.forEach(function (trt) {
      result.config.metrics.forEach(function (m) {
        rows.push(flattenRow(result, trt, 'overall', '',
          result.overall[trt][m.name], m, alpha));
      });
    });
    return rows;
  }

  function flattenSegments(result) {
    var alpha = result.config.alpha;
    var rows = [];
    (result.config.segmentCols || []).forEach(function (col) {
      result.treatments.forEach(function (trt) {
        result.config.metrics.forEach(function (m) {
          (result.segments[trt][col][m.name] || []).forEach(function (r) {
            rows.push(flattenRow(result, trt, 'segment', col, r, m, alpha));
          });
        });
      });
    });
    return rows;
  }

  function flattenOverTime(result) {
    var alpha = result.config.alpha;
    var rows = [];
    if (!result.overTime) return rows;
    result.treatments.forEach(function (trt) {
      result.config.metrics.forEach(function (m) {
        (result.overTime.results[trt][m.name] || []).forEach(function (p) {
          var row = flattenRow(result, trt, 'cumulative', '', p, m, alpha);
          row.segment = p.date;          // reuse the segment slot for the cutoff date
          row.segment_column = 'date';
          rows.push(row);
        });
      });
    });
    return rows;
  }

  function flattenAll(result) {
    return flattenOverall(result).concat(flattenSegments(result), flattenOverTime(result));
  }

  // ── serialisation ─────────────────────────────────────────────────────────
  function csvCell(v) {
    var s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCsv(rows, columns) {
    columns = columns || COLUMNS;
    var out = [columns.join(',')];
    rows.forEach(function (r) {
      out.push(columns.map(function (c) { return csvCell(r[c]); }).join(','));
    });
    return out.join('\r\n');
  }

  // TSV for clipboard: Lark Sheets and Docs both split tab-separated text into
  // real table cells, so tabs beat commas here. Strip tabs/newlines from values.
  function tsvCell(v) {
    var s = v == null ? '' : String(v);
    return s.replace(/[\t\r\n]+/g, ' ');
  }

  function toTsv(rows, columns) {
    columns = columns || COLUMNS;
    var out = [columns.join('\t')];
    rows.forEach(function (r) {
      out.push(columns.map(function (c) { return tsvCell(r[c]); }).join('\t'));
    });
    return out.join('\n');
  }

  /* Rounded, human-readable variant for pasting into a writeup. Percentages
   * come out as percentages so nobody has to reformat a column of 0.1251. */
  var READABLE = ['treatment', 'segment_column', 'segment', 'metric', 'role',
    'n_control', 'n_treatment', 'rate_control', 'rate_treatment',
    'rel_lift', 'ci_low', 'ci_high', 'p_value', 'p_adjusted', 'verdict'];

  function readable(rows) {
    var R = root.AB.render;
    return rows.map(function (r) {
      var isRate = r.metric_kind === 'binary';
      var fmtLevel = function (v) { return v === '' ? '' : (isRate ? R.pct(v) : R.num(v)); };
      return {
        treatment: r.treatment + ' vs ' + r.control,
        segment_column: r.segment_column,
        segment: r.segment,
        metric: r.metric,
        role: r.role,
        n_control: r.n_control,
        n_treatment: r.n_treatment,
        rate_control: fmtLevel(r.rate_control),
        rate_treatment: fmtLevel(r.rate_treatment),
        rel_lift: r.rel_lift === '' ? 'n/a' : R.signedPct(r.rel_lift),
        ci_low: r.ci_low === '' ? '' : R.signedPct(r.ci_low),
        ci_high: r.ci_high === '' ? '' : R.signedPct(r.ci_high),
        p_value: R.pFmt(r.p_value),
        // Blank rather than "—" so an uncorrected row reads as "not applicable"
        // instead of "we tried and got nothing".
        p_adjusted: r.p_adjusted === '' ? '' : R.pFmt(r.p_adjusted),
        verdict: r.verdict
      };
    });
  }

  // ── browser actions ───────────────────────────────────────────────────────
  function download(filename, text, mime) {
    var blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Revoke on the next tick; revoking synchronously can cancel the download.
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    // file:// without a secure context has no async clipboard — fall back.
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      ok ? resolve() : reject(new Error('Clipboard unavailable'));
    });
  }

  function stamp() {
    var d = new Date();
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' +
      p(d.getHours()) + p(d.getMinutes());
  }

  // The report owns its styles. CSSOM reads can fail under file:// and must
  // never produce an unstyled download. No external assets are required.
  var REPORT_CSS = `
:root{color-scheme:light;--ink:#172435;--muted:#657489;--line:#dfe6ee;--blue:#2563eb;--pos:#18794e;--neg:#bf3545;--font-text:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;--primary:#2563eb;--canvas:#fff}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:100px}body{margin:0;background:#f3f6fa;color:var(--ink);font:15px/1.6 var(--font-text);-webkit-font-smoothing:antialiased}h1,h2,p{margin:0}a{color:inherit}button{font:inherit;cursor:pointer}code{font:12px ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}svg{max-width:100%}
.report-topbar{background:#fff;border-bottom:1px solid var(--line)}.report-topbar-inner{max-width:1240px;margin:auto;min-height:70px;padding:16px 32px;display:flex;align-items:center;justify-content:space-between;gap:16px}.report-brand{display:flex;align-items:center;gap:12px;font-weight:700;letter-spacing:-.4px}.report-mark{display:grid;place-items:center;width:34px;height:34px;background:#172d4c;color:#fff;border-radius:10px;font-size:12px;letter-spacing:0}.report-topbar small{color:var(--muted)}.report-print{background:#fff;border:1px solid var(--line);border-radius:100px;padding:8px 17px;color:var(--ink);white-space:nowrap}.report-print:hover{background:#f3f6fa}
.report-shell{max-width:1240px;padding:36px 32px 64px;margin:auto}.report-hero{background:#172d4c;color:#fff;border-radius:24px;padding:38px 40px;position:relative;overflow:hidden}.report-kicker,.eyebrow{text-transform:uppercase;font-size:11px;font-weight:700;letter-spacing:1.6px;color:var(--muted);margin-bottom:10px}.report-hero .report-kicker{color:#a8c4ee}.report-hero h1{font-size:clamp(30px,4vw,44px);line-height:1.15;letter-spacing:-1.5px;margin-bottom:12px}.report-hero .report-description{color:#cbd9eb;max-width:680px;font-size:16px}.report-chips{display:flex;gap:8px;flex-wrap:wrap;margin-top:24px}.report-chip{font-size:12px;background:#294260;border:1px solid #3a536f;border-radius:8px;padding:5px 11px;color:#e0ebf9}.report-source{font-size:12px;color:#9fb4ce;margin-top:19px;overflow-wrap:anywhere}
.report-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin:22px 0}.report-summary-card{background:#fff;padding:22px 24px;border:1px solid var(--line);border-radius:16px}.report-summary-card small{display:block;color:var(--muted);font-size:12px}.report-summary-card strong{font-size:32px;font-weight:650;letter-spacing:-1px;line-height:1.5;font-variant-numeric:tabular-nums}.report-summary-card p{font-size:12px;color:var(--muted)}.report-summary-card.positive strong{color:var(--pos)}.report-summary-card.negative strong{color:var(--neg)}
.report-context{font-size:13px;color:var(--muted);margin:4px 0 24px}.report-nav{position:sticky;top:0;z-index:10;display:flex;flex-wrap:wrap;gap:6px;padding:10px;background:#ffffffed;border:1px solid var(--line);border-radius:14px;backdrop-filter:blur(12px);margin-bottom:28px}.report-nav a{text-decoration:none;font-size:13px;padding:8px 15px;border-radius:9px;font-weight:600}.report-nav a:hover{color:var(--blue);background:#edf3ff}body:not(:has(:target)) .report-nav a[href="#overall"],body:has(#overall:target) .report-nav a[href="#overall"],body:has(#overtime:target) .report-nav a[href="#overtime"],body:has(#segments:target) .report-nav a[href="#segments"],body:has(#methodology:target) .report-nav a[href="#methodology"]{color:var(--blue);background:#edf3ff}.report-nav a:focus-visible,.report-print:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.tile{margin:0 0 28px;padding:30px;background:#fff;border:1px solid var(--line);border-radius:20px;scroll-margin-top:94px}.tile .wrap{max-width:none;margin:0;padding:0}.tile-head{margin-bottom:26px}.tile-head h2{font-size:26px;letter-spacing:-.8px;font-weight:650;line-height:1.3}.tile-head>.t-body{color:var(--muted);font-size:14px;margin-top:6px}.t-caption{font-size:12px;line-height:1.6}.t-body-strong{font-weight:650}.trt-label{display:block;font-size:13px;font-weight:700;color:#43536a;margin:22px 0 16px}.kpi-section:first-of-type .trt-label{margin-top:0}.kpi-section+.kpi-section{margin-top:32px}.kpi-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.kpi{background:#fafbfd;border:1px solid var(--line);border-top:3px solid #b8c4d3;border-radius:14px;padding:20px;min-width:0}.kpi.report-positive{border-top-color:var(--pos)}.kpi.report-negative{border-top-color:var(--neg)}.kpi-label{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:18px}.kpi-name{display:block;width:100%;font-size:14px;font-weight:650;overflow-wrap:anywhere}.kpi-value{font-size:35px;font-weight:650;letter-spacing:-1.2px;line-height:1.2;font-variant-numeric:tabular-nums;margin-bottom:10px}.kpi-rate{font-size:12px;color:#526176;line-height:1.8;min-height:42px}.kpi-verdict{font-weight:650;display:inline-block}.kpi-meta{border-top:1px solid var(--line);padding-top:14px;margin-top:14px;color:#526176;font-size:11px;line-height:1.85;overflow-wrap:anywhere}.kpi-meta .dim{color:#788598}.val-pos{color:var(--pos)}.val-neg{color:var(--neg)}.val-neutral{color:var(--muted)}.tag,.pill-verdict{display:inline-block;padding:3px 9px;border-radius:6px;font-size:10px;line-height:1.5;font-weight:600}.tag-success,.verdict-pos{background:#e6f3ec;color:var(--pos)}.tag-guard{background:#fff1d6;color:#8a6318}.tag-kind,.verdict-none{background:#eaf0f6;color:#61728a}.verdict-neg{background:#fcebed;color:var(--neg)}
.tbl-block{margin:24px 0 32px;min-width:0}.tbl-block:last-child{margin-bottom:0}.tbl-caption{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:14px;font-weight:650;margin-bottom:14px;overflow-wrap:anywhere}.tbl-scope{font-weight:400;color:var(--muted)}.tbl-scroll{overflow-x:auto;border:1px solid var(--line);border-radius:12px}.tbl{border-collapse:collapse;width:100%;font-size:12px;white-space:nowrap}.tbl th{background:#f2f5f9;color:#61728a;text-align:left;font-size:10px;letter-spacing:.3px;padding:13px 14px;font-weight:650;border-bottom:1px solid var(--line)}.tbl td{padding:15px 14px;border-bottom:1px solid #edf1f6}.tbl tbody tr:last-child td{border-bottom:0}.tbl tbody tr:nth-child(even){background:#fafbfd}.tbl .r{text-align:right}.c-num,.c-pair,.c-strong{font-variant-numeric:tabular-nums}.c-seg,.c-strong{font-weight:600}.tbl tr.low{color:#7d8998}.tbl-note{font-size:12px;color:var(--muted);margin-top:12px;max-width:900px}
.chart-block{border:1px solid var(--line);border-radius:14px;padding:22px;margin:18px 0 26px;break-inside:avoid;min-width:0}.chart-title{font-size:14px;display:flex;align-items:center;flex-wrap:wrap;gap:8px;font-weight:650;overflow-wrap:anywhere}.chart-sub{font-size:12px;color:var(--muted);margin:5px 0 18px}.chart-svg{display:block;width:100%;height:auto;overflow:visible}.chart-grid-line{stroke:#e6ebf2;stroke-width:1}.chart-zero-line{stroke:#a6b2c2;stroke-width:1;stroke-dasharray:3 3}.chart-alpha-line{stroke:var(--neg);stroke-width:1;stroke-dasharray:4 3;opacity:.65}.chart-band{fill:var(--pos);opacity:.1}.chart-band-neg{fill:var(--neg);opacity:.08}.chart-line{fill:none;stroke:var(--pos);stroke-width:2;stroke-linejoin:round}.chart-line-neg{fill:none;stroke:var(--neg);stroke-width:2;stroke-linejoin:round}.chart-line-p{fill:none;stroke:var(--blue);stroke-width:1.75}.chart-axis-text{font-family:var(--font-text);font-size:10px;fill:var(--muted)}.chart-dot{fill:#fff;stroke-width:2}.chart-dot-pos{stroke:var(--pos)}.chart-dot-neg{stroke:var(--neg)}.chart-legend{display:flex;gap:15px;flex-wrap:wrap;font-size:11px;color:var(--muted);margin-top:14px}.chart-legend span{display:inline-flex;align-items:center;gap:6px}.swatch{width:14px;height:3px;border-radius:2px;display:inline-block}.swatch-pos{background:var(--pos)}.swatch-neg,.swatch-alpha{background:var(--neg)}.swatch-p{background:var(--blue)}
.report-methods{background:#fff;border:1px solid var(--line);border-radius:20px;margin-top:28px;scroll-margin-top:94px}.report-methods>summary{cursor:pointer;padding:24px 30px;font-weight:650;font-size:16px}.report-methods>summary::marker{color:var(--blue)}.report-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 24px;padding:0 30px 24px;font-size:12px;color:var(--muted)}.report-meta p{padding:10px 0;border-bottom:1px solid #edf1f6;overflow-wrap:anywhere}.report-methods .tile{margin:0;border:0;border-top:1px solid var(--line);border-radius:0 0 20px 20px}.stat-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin:26px 0}.stat-v{font-size:26px;font-weight:650;font-variant-numeric:tabular-nums}.stat-k{color:var(--muted)}.prose{border-top:1px solid var(--line);padding-top:22px;color:#526176}.prose p{margin-bottom:12px;overflow-wrap:anywhere}.status{display:flex;gap:12px;background:#f1f8f5;padding:16px;border-radius:12px;margin:20px 0}.status-warn{background:#fff3dc}.status-icon{color:var(--pos)}.status-warn .status-icon{color:#916719}.status-title{font-size:13px}.status-detail{color:var(--muted)}.report-footer{font-size:12px;color:var(--muted);display:flex;justify-content:space-between;gap:16px;border-top:1px solid var(--line);padding-top:24px;margin-top:32px}.report-footer p{max-width:660px}
@media(max-width:1000px){.kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.report-summary{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:620px){.report-topbar-inner{padding:14px 18px}.report-topbar small{display:none}.report-shell{padding:20px 14px 40px}.report-hero{padding:28px 24px;border-radius:18px}.report-summary{gap:10px}.report-summary-card{padding:16px}.report-summary-card strong{font-size:27px}.tile{padding:23px 18px;border-radius:16px}.kpi-grid{grid-template-columns:1fr}.kpi-value{font-size:38px}.report-nav{gap:0;padding:6px}.report-nav a{padding:8px 10px;font-size:12px}.report-meta{grid-template-columns:1fr;padding:0 20px 20px}.report-methods>summary{padding:22px 20px}.stat-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.chart-block{padding:17px 12px}.report-footer{flex-direction:column}.kpi-rate{min-height:0}}
@media print{@page{size:A4;margin:14mm}body{background:#fff;font-size:10pt;-webkit-print-color-adjust:exact;print-color-adjust:exact}.report-shell{padding:0;max-width:none}.report-topbar,.report-nav,.report-print{display:none}.report-hero{padding:24px 28px}.report-hero h1{font-size:28px}.report-summary{grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.report-summary-card{padding:12px}.report-summary-card strong{font-size:24px}.tile{padding:20px 0;border:0;border-top:1px solid var(--line);border-radius:0}.tile-head{break-after:avoid}.kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.kpi,.tbl-block,.chart-block{break-inside:avoid}.kpi{padding:15px}.kpi-value{font-size:28px}.chart-svg{max-height:220px}.tbl-scroll{overflow:visible}.tbl{white-space:normal;font-size:9px}.tbl th,.tbl td{padding:8px}.report-methods{border:0}.report-methods>summary{padding:20px 0}.report-meta{padding:0;grid-template-columns:1fr 1fr}.report-footer{font-size:9px}}
`;

  function buildHtmlReport(result, resultsHtml, fileName) {
    var cfg = result.config;
    var corr = result.correction;
    var method = root.AB.render.methodLabel(corr.method);
    var seq = corr.sequential;
    var meta = [
      'Source: ' + (fileName || 'CSV'),
      'Granularity: per unit (binary = MAX across dates, continuous = SUM)',
      'Control: ' + cfg.controlName,
      'Treatments: ' + result.treatments.join(', '),
      'Base alpha: ' + cfg.alpha + ' (two-sided)',
      'Statistical correction: ' + method +
        (corr.method === 'none' ? '' : corr.method === 'exp'
          ? '. ' + (seq.applied ? 'Day ' + seq.looks + ' of ' + seq.plannedDays + ', start ' + seq.startDate +
              ', first analysis day ' + seq.firstLookDay : 'Fixed-look allocation') + '. ' +
            (corr.forVerdict ? 'Verdicts use the threshold or relative confidence interval.' : 'Verdicts use base alpha.') :
          '. Overall family size is ' + corr.overallFamilyN + ' (success metrics × arms). ' +
          (corr.forVerdict ? 'Verdicts use adjusted p-values where available.' : 'Verdicts use raw p-values.')),
      'Units analysed: ' + result.diagnostics.unitsOut +
        ' (from ' + result.diagnostics.rowsIn + ' rows)'
    ];

    /* Drop interactive-only chrome from the static report. Sections are marked
     * with data-export-omit rather than matched on their markup, so restyling a
     * tile cannot silently break this. Parsed via a detached DOM instead of a
     * regex — nested tags make regex stripping unreliable. */
    var holder = document.createElement('div');
    holder.innerHTML = resultsHtml;
    holder.querySelectorAll('[data-export-omit]').forEach(function (el) { el.remove(); });
    holder.querySelectorAll('.chart-hit').forEach(function (el) { el.remove(); });
    holder.querySelectorAll('.kpi').forEach(function (card) {
      if (card.querySelector('.kpi-verdict.val-neg')) card.classList.add('report-negative');
      else if (card.querySelector('.kpi-verdict.val-pos')) card.classList.add('report-positive');
    });
    var diagnostics = holder.querySelector('#data');
    var diagnosticsHtml = diagnostics ? diagnostics.outerHTML : '';
    if (diagnostics) diagnostics.remove();
    var body = holder.innerHTML;
    var esc = root.AB.render.esc;
    var int = root.AB.render.int;
    var counts = { positive: 0, negative: 0, not_sig: 0, monitoring: 0, unavailable: 0 };
    result.treatments.forEach(function (trt) {
      cfg.metrics.forEach(function (m) {
        var verdict = root.AB.analyze.verdictOf(result.overall[trt][m.name], corr.forVerdict);
        counts[verdict] = (counts[verdict] || 0) + 1;
      });
    });
    var comparisonCount = result.treatments.length * cfg.metrics.length;
    var roles = ['success', 'guardrail', 'monitoring'].map(function (role) {
      return cfg.metrics.filter(function (m) { return m.role === role; }).length + ' ' + role;
    }).join(' / ');
    var dates = result.overTime && result.overTime.dates;
    var period = dates && dates.length ? dates[0] + ' to ' + dates[dates.length - 1] : 'Date range not supplied';
    var nav = '<a href="#overall">Overall results</a>' +
      (holder.querySelector('#overtime') ? '<a href="#overtime">Trends</a>' : '') +
      (holder.querySelector('#segments') ? '<a href="#segments">Segments</a>' : '') +
      '<a href="#methodology">Methods &amp; data</a>';
    var summaries = [
      [int(result.diagnostics.unitsOut), 'Units analysed', int(result.diagnostics.rowsIn) + ' source rows', ''],
      [int(comparisonCount), 'Overall comparisons', int(cfg.metrics.length) + ' metrics / ' + int(result.treatments.length) + ' treatment(s)', ''],
      [int(counts.positive), 'Significant positive', '', 'positive'],
      [int(counts.negative), 'Significant negative', '', 'negative']
    ].map(function (item) {
      return '<div class="report-summary-card ' + item[3] + '"><small>' + item[1] +
        '</small><strong>' + item[0] + '</strong>' + (item[2] ? '<p>' + item[2] + '</p>' : '') + '</div>';
    }).join('');
    var generated = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

    return '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title>Experiment results (' + esc(fileName || 'CSV') + ')</title>' +
      '<style>' + REPORT_CSS + '</style></head><body>' +
      '<header class="report-topbar"><div class="report-topbar-inner">' +
      '<div class="report-brand"><span class="report-mark">AB</span>AB Calculator</div>' +
      '<small>Generated ' + esc(generated) + '</small>' +
      '<button class="report-print" onclick="window.print()">Print / Save PDF</button>' +
      '</div></header><main class="report-shell">' +
      '<section class="report-hero"><h1>Experiment results</h1>' +
      '<div class="report-chips"><span class="report-chip">' + esc(period) + '</span>' +
      '<span class="report-chip">Control: ' + esc(cfg.controlName) + '</span>' +
      '<span class="report-chip">' + esc(method) + '</span></div>' +
      '<p class="report-source">Source: ' + esc(fileName || 'CSV') + '</p></section>' +
      '<section class="report-summary" aria-label="Readout summary">' + summaries + '</section>' +
      '<p class="report-context">' + esc(roles) + '. ' +
      int(counts.monitoring) + ' informational and ' + int(counts.unavailable) + ' unavailable comparison(s). ' +
      'Review guardrails alongside success metrics before making a decision.</p>' +
      (result.srm.detected ? '<div class="status status-warn"><strong>Assignment imbalance detected. Investigate data quality before interpreting these results.</strong></div>' : '') +
      '<nav class="report-nav" aria-label="Report sections">' + nav + '</nav>' + body +
      '<details class="report-methods" id="methodology" open><summary>Methodology &amp; data checks</summary>' +
      '<div class="report-meta">' + meta.map(function (m) { return '<p>' + esc(m) + '</p>'; }).join('') +
      '</div>' + diagnosticsHtml + '</details>' +
      '</main></body></html>';
  }

  root.AB = root.AB || {};
  root.AB.export = {
    COLUMNS: COLUMNS,
    READABLE: READABLE,
    flattenOverall: flattenOverall,
    flattenSegments: flattenSegments,
    flattenOverTime: flattenOverTime,
    flattenAll: flattenAll,
    readable: readable,
    toCsv: toCsv,
    toTsv: toTsv,
    download: download,
    copyText: copyText,
    stamp: stamp,
    buildHtmlReport: buildHtmlReport
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = root.AB.export;
})(typeof globalThis !== 'undefined' ? globalThis : this);
