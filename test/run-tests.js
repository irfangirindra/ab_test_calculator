#!/usr/bin/env node
/* Headless test suite. Run with:  node test/run-tests.js
 *
 * The modules are plain classic scripts that attach to globalThis.AB, so they
 * load in node with no shim. app.js is excluded because it touches the DOM at
 * load time; export.js loads fine because only its download / clipboard /
 * HTML-report functions need a document, and those are not called here.
 *
 * The golden conversion counts come from the real experiment exports and encode
 * the whole point of this tool: unit-level aggregation counts a unit that
 * converted on ANY date, where the old notebook's row-level dedup kept only the
 * unit's first date.
 */
'use strict';

require('../js/stats.js');
require('../js/csv.js');
require('../js/aggregate.js');
require('../js/analyze.js');
require('../js/render.js');
require('../js/export.js');

var AB = globalThis.AB;
var fs = require('fs');
var path = require('path');

var pass = 0, fail = 0;

function ok(label, cond, detail) {
  if (cond) { pass++; return; }
  fail++;
  console.log('  FAIL  ' + label + (detail ? '  — ' + detail : ''));
}

function eq(label, got, want) {
  ok(label, got === want, 'got ' + got + ', want ' + want);
}

function near(label, got, want, tol) {
  ok(label, Math.abs(got - want) <= (tol || 1e-9) * Math.max(1, Math.abs(want)),
    'got ' + got + ', want ' + want);
}

function section(name) { console.log('\n' + name); }

// ── distributions ───────────────────────────────────────────────────────────
/* Cross-checked against normalization-free numerical integration (so the
 * reference does not depend on our own logGamma). Constants below were
 * produced that way, not recalled. */
section('distributions');
var S = AB.stats;
near('normCdf(1.96)', S.normCdf(1.96), 0.9750021048517795, 1e-12);
near('normSf(10) far tail', S.normSf(10), 7.619853024160525e-24, 1e-7);
near('normPpf(0.975)', S.normPpf(0.975), 1.959963984540054, 1e-9);
near('chi2Sf(3.8414588,1)', S.chi2Sf(3.841458820694124, 1), 0.05, 1e-9);
near('chi2Sf(0.5,3)', S.chi2Sf(0.5, 3), 0.9188914116546933, 1e-10);
near('chi2Sf(12.7,4)', S.chi2Sf(12.7, 4), 0.012838591451519272, 1e-10);
near('tSf2(2,10)', S.tSf2(2, 10), 0.0733880347707397, 1e-10);
near('tSf2(2.5,137.3) non-integer df', S.tSf2(2.5, 137.3), 0.013596539481759557, 1e-10);
near('tPpf(0.975,10)', S.tPpf(0.975, 10), 2.2281388519649385, 1e-8);
// The far chi-square tail must not collapse to 0 — a broken SRM should report
// a real p-value, not "p = 0.0000".
ok('chi2Sf(100,5) keeps tail precision', S.chi2Sf(100, 5) > 0 && S.chi2Sf(100, 5) < 1e-19,
  'got ' + S.chi2Sf(100, 5));

section('two-proportion z-test (notebook parity)');
var z = S.twoProportionZ({ nCtrl: 41295, convCtrl: 6600, nTrt: 41295, convTrt: 6779, alpha: 0.05 });
// Independent recomputation of the notebook's exact formula.
var rc = 6600 / 41295, rt = 6779 / 41295, dd = rt - rc;
var pp = (6600 + 6779) / (41295 * 2);
near('z statistic', z.stat, dd / Math.sqrt(pp * (1 - pp) * (2 / 41295)), 1e-12);
near('relative lift', z.lift, dd / rc, 1e-12);
var sed = Math.sqrt(rc * (1 - rc) / 41295 + rt * (1 - rt) / 41295);
near('CI low (unpooled SE / control rate)', z.ciLo, (dd - S.normPpf(0.975) * sed) / rc, 1e-12);

var z0 = S.twoProportionZ({ nCtrl: 500, convCtrl: 0, nTrt: 500, convTrt: 12, alpha: 0.05 });
eq('control rate 0 -> lift undefined', z0.liftDefined, false);
ok('control rate 0 -> NaN lift, not 0', isNaN(z0.lift));
eq('control rate 0 -> direction from rateDiff', z0.sig, 'positive');
var zz = S.twoProportionZ({ nCtrl: 500, convCtrl: 0, nTrt: 500, convTrt: 0, alpha: 0.05 });
eq('both arms 0 -> not_sig', zz.sig, 'not_sig');
ok('p-value never exceeds 1', zz.pVal <= 1, 'got ' + zz.pVal);

section('Welch t-test');
var c = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], t = c.map(function (v) { return v + 2; });
var sum = function (a) { return a.reduce(function (s, v) { return s + v; }, 0); };
var sq = function (a) { return a.reduce(function (s, v) { return s + v * v; }, 0); };
var w = S.welchT({
  nCtrl: 10, sumCtrl: sum(c), sumSqCtrl: sq(c),
  nTrt: 10, sumTrt: sum(t), sumSqTrt: sq(t), alpha: 0.05
});
near('mean control', w.rCtrl, 5.5, 1e-12);
near('mean treatment', w.rTrt, 7.5, 1e-12);
near('equal variances -> df = 18', w.df, 18, 1e-9);
near('t statistic', w.stat, 2 / Math.sqrt(2 * (55 / 6) / 10), 1e-10);

section('SRM');
var even = S.srm({ counts: [{ variant: 'C', n: 41295 }, { variant: 'V', n: 41295 }], alpha: 0.05 });
eq('even split not flagged', even.detected, false);
var uneven = [{ variant: 'C', n: 66000 }, { variant: 'V', n: 16590 }];
eq('80/20 data flagged under even expectation',
  S.srm({ counts: uneven, alpha: 0.05 }).detected, true);
eq('80/20 data not flagged under 80/20 expectation',
  S.srm({ counts: uneven, expectedRatio: { C: 80, V: 20 }, alpha: 0.05 }).detected, false);

// ── multiplicity corrections ────────────────────────────────────────────────
section('multiplicity (adjusted p-values)');
var P4 = [0.01, 0.02, 0.03, 0.045];

// Bonferroni: p * n, capped at 1.
var bonf = S.bonferroniAdjust(P4);
near('bonferroni p*n', bonf[0], 0.04, 1e-12);
near('bonferroni caps at 1', S.bonferroniAdjust([0.4, 0.5, 0.6])[2], 1, 1e-12);

/* BH reference computed by hand from the step-up definition:
 *   raw   p*n/rank            running min from the largest down
 *   .045  .045*4/4 = .045     .045
 *   .03   .03 *4/3 = .04      .04
 *   .02   .02 *4/2 = .04      .04   <- pulled down by the .03 term
 *   .01   .01 *4/1 = .04      .04
 */
var bh = S.bhAdjust(P4);
near('BH largest is p*n/n = p', bh[3], 0.045, 1e-12);
near('BH rank 3', bh[2], 0.04, 1e-12);
near('BH rank 2 takes running min', bh[1], 0.04, 1e-12);
near('BH rank 1 takes running min', bh[0], 0.04, 1e-12);
ok('BH is never stricter than Bonferroni',
  bh.every(function (v, i) { return v <= bonf[i] + 1e-12; }));
ok('BH monotone in p', bh[0] <= bh[1] + 1e-12 && bh[1] <= bh[2] + 1e-12 &&
  bh[2] <= bh[3] + 1e-12);

// Order independence: the same set shuffled must give each member the same value.
var shuffled = [0.03, 0.045, 0.01, 0.02];
var bhS = S.bhAdjust(shuffled);
near('BH order independent (0.01)', bhS[2], bh[0], 1e-12);
near('BH order independent (0.045)', bhS[1], bh[3], 1e-12);

// Single-member family must not move the p-value at all.
near('bonferroni family of 1 is identity', S.bonferroniAdjust([0.037])[0], 0.037, 1e-12);
near('BH family of 1 is identity', S.bhAdjust([0.037])[0], 0.037, 1e-12);

/* Non-finite p-values are degenerate tests carrying no evidence. They must not
 * count toward n, or they would penalise every real test beside them. */
var withNaN = S.bonferroniAdjust([0.01, NaN, 0.02]);
near('NaN held out of n (n=2, not 3)', withNaN[0], 0.02, 1e-12);
ok('NaN stays NaN', isNaN(withNaN[1]));
ok('all-NaN family survives', S.bhAdjust([NaN, NaN]).every(isNaN));
eq('empty family returns empty', S.adjustPValues([], 'bh').length, 0);
near('method "none" passes p through', S.adjustPValues([0.03], 'none')[0], 0.03, 1e-12);

section('group sequential testing (O\'Brien-Fleming)');
var GST_A = 0.05;
near('OBF spend at t=1 is all of alpha', S.obfSpend(1, GST_A), GST_A, 1e-15);
near('OBF spend at t=0.5', S.obfSpend(0.5, GST_A), 2 * S.normSf(S.normPpf(0.975) / Math.SQRT1_2), 1e-15);
near('single look GST threshold = alpha', S.gstThresholds([1], GST_A)[0], GST_A, 1e-12);
near('first look threshold = spend at that look', S.gstThresholds([0.4, 1], GST_A)[0],
  S.obfSpend(0.4, GST_A), 1e-9);

var ts15 = []; for (var gi = 1; gi <= 15; gi++) ts15.push(gi / 15);
var th15 = S.gstThresholds(ts15, GST_A);
ok('GST thresholds increase with each look',
  th15.every(function (v, i) { return i === 0 || v > th15[i - 1]; }));
ok('final GST threshold below alpha with interim looks', th15[14] < GST_A && th15[14] > 0.02,
  String(th15[14]));
ok('early GST threshold is very strict', th15[0] < 1e-10, String(th15[0]));
ok('nominal threshold never exceeds cumulative spend',
  th15.every(function (v, i) { return v <= S.obfSpend(ts15[i], GST_A) + 1e-12; }));

/* Overall type-I error under H0 must equal alpha. Checked by Monte Carlo,
 * independent of the recursion, with a seeded LCG so the test is deterministic. */
(function () {
  var seed = 12345;
  var rnd = function () { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed + 0.5) / 2147483648; };
  var ts = [0.2, 0.4, 0.6, 0.8, 1];
  var b = S.gstThresholds(ts, GST_A).map(function (p) { return S.normPpf(1 - p / 2); });
  var N = 200000, rej = 0;
  for (var n = 0; n < N; n++) {
    var sc = 0, tp = 0;
    for (var k = 0; k < ts.length; k++) {
      var g = Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
      sc += g * Math.sqrt(ts[k] - tp); tp = ts[k];
      if (Math.abs(sc / Math.sqrt(ts[k])) > b[k]) { rej++; break; }
    }
  }
  near('GST keeps overall false positive rate at alpha (MC, 5 looks)', rej / N, GST_A, 0.004 / GST_A);
})();

section('Sequential binary regression');
// Independent reference: Python statistics.NormalDist replay of the published
// 1.8.12 SpendingFunctions. Dashboard rounds these to 0.043 and 0.020.
near('EXP daily alpha day 31/35', S.expThresholds(31, 0.05, 35)[30], 0.043224462908147965, 1e-11);
near('EXP floor at early looks', S.expThresholds(1, 0.05, 35)[0], 0.00000056, 1e-12);
ok('allocation must precede nonlinear spending',
  Math.abs(S.expThresholds(20, 0.025, 35)[19] - S.expThresholds(20, 0.05, 35)[19] / 2) > 0.00001);
// Synthetic conversion counts for a negative treatment effect.
var binaryEffect = S.expTest({kind: 'binary', control: {n: 1000, conv: 850},
  treatment: {n: 1200, conv: 970}, alpha: 0.043224462908147965});
ok('Binary conversion p-value meets allocated alpha', binaryEffect.pVal < 0.043224462908147965);
near('Binary conversion absolute effect', binaryEffect.absDiff, 970 / 1200 - 850 / 1000, 0.001);
ok('Binary conversion relative interval excludes zero', binaryEffect.ciHi < 0);
eq('Binary conversion is significantly negative', binaryEffect.sig, 'negative');
var expRowsInput = [];
[['CONTROL',1000,850],['TREATMENT',1200,970]].forEach(function (v) {
  for (var i = 0; i < v[1]; i++) expRowsInput.push(['2026-01-31', v[0] + i, v[0],
    i < v[2] ? 1 : 0, i < v[2] ? 1 : 0, i < v[2] ? 1 : 0]);
});
var parityData = {headers:['date','unit','variant','payment','login','submit'], rows:expRowsInput};
var parityCfg = {unitCol:'unit',variantCol:'variant',dateCol:'date',controlName:'CONTROL',
  alpha:0.05,experimentStart:'2026-01-01',plannedDays:35,correction:'exp',correctionForVerdict:true,
  metrics:[{name:'payment',kind:'binary',role:'guardrail'}, {name:'login',kind:'binary',role:'success'},
    {name:'submit',kind:'binary',role:'monitoring'}]};
var parityRun = AB.analyze.run(parityData,parityCfg);
near('full path payment matches direct regression p', parityRun.overall.TREATMENT.payment.pVal, binaryEffect.pVal, 1e-10);
near('calendar start drives 31 looks despite only one CSV date', parityRun.overall.TREATMENT.payment.threshold,
  0.043224462908147965, 1e-11);
eq('full path payment matches direct regression verdict', AB.analyze.verdictOf(parityRun.overall.TREATMENT.payment,true), 'negative');
eq('monitoring never contributes a verdict', AB.analyze.verdictOf(parityRun.overall.TREATMENT.submit,true), 'monitoring');
var extraGuard = AB.analyze.run(parityData,Object.assign({},parityCfg,{metrics:parityCfg.metrics.map(function(m){
  return Object.assign({},m,{role:m.name === 'submit' ? 'guardrail' : m.role});
})}));
near('manual guardrail does not consume success alpha',extraGuard.overall.TREATMENT.login.threshold,
  parityRun.overall.TREATMENT.login.threshold,1e-12);
near('manual submit uses the same rule as payment',extraGuard.overall.TREATMENT.submit.threshold,
  extraGuard.overall.TREATMENT.payment.threshold,1e-12);
var unavailable = S.expTest({kind:'binary',control:{n:100,conv:0},treatment:{n:100,conv:10},alpha:0.05});
ok('unsupported boundary fit has no invented p-value', unavailable.unavailable && !isFinite(unavailable.pVal));

// The inspected library combines the p branch with a relative-CI branch.
eq('EXP preserves relative-CI significance even if p exceeds alpha',
  S.expClassify({pVal:0.1,lift:0.5,seRel:0.1},0.05),'positive');
near('EXP relative interval uses allocated alpha', binaryEffect.ciAlpha,0.043224462908147965,1e-12);
var hc0 = S.expTest({kind:'continuous',control:{n:100,sum:200,sumSq:500},
  treatment:{n:100,sum:220,sumSq:584},alpha:0.05});
near('HC0 absolute SE from independent residual sums',hc0.seAbs,Math.sqrt(0.02),1e-12);
near('continuous relative delta SE includes denominator uncertainty',hc0.seRel,
  Math.sqrt(0.01/4 + 2.2*2.2*0.01/16),1e-12);
var withGap = AB.analyze.run(parityData,Object.assign({},parityCfg,{experimentStart:'2026-01-02'}));
eq('changing start changes elapsed daily look count',withGap.correction.sequential.looks,30);
ok('changing start changes decision threshold',withGap.overall.TREATMENT.payment.threshold < parityRun.overall.TREATMENT.payment.threshold);

section('role-aware correction');
var roleData = AB.csv.parse([
  'unit,variant,win_a,win_b,win_c,guard',
  // 300 rows are generated below; header only here.
].join('\n'));
(function () {
  // Treatment beats control on win_a only; guard is deliberately near-neutral.
  var rows = [];
  for (var i = 0; i < 400; i++) {
    var isTrt = i % 2 === 0;
    rows.push([
      'u' + i, isTrt ? 'VAR' : 'CONTROL',
      isTrt ? (i % 4 === 0 ? 1 : 0) : (i % 10 === 0 ? 1 : 0),   // strong effect
      i % 7 === 0 ? 1 : 0,
      i % 11 === 0 ? 1 : 0,
      isTrt ? (i % 6 === 0 ? 1 : 0) : (i % 5 === 0 ? 1 : 0)     // guardrail dip
    ]);
  }
  roleData.rows = rows;
})();

var roleCfg = {
  unitCol: 'unit', variantCol: 'variant', dateCol: null, controlName: 'CONTROL',
  segmentCols: [], alpha: 0.05,
  metrics: [
    { name: 'win_a', kind: 'binary', role: 'success' },
    { name: 'win_b', kind: 'binary', role: 'success' },
    { name: 'win_c', kind: 'binary', role: 'success' },
    { name: 'guard', kind: 'binary', role: 'guardrail' }
  ],
  correction: 'bh', correctionForVerdict: true
};

var rr = AB.analyze.run(roleData, roleCfg);
eq('family spans success metrics only, not guardrails',
  rr.correction.overallFamilyN, 3);
eq('guardrail not corrected', rr.overall.VAR.guard.corrected, false);
eq('guardrail pAdj equals raw p', rr.overall.VAR.guard.pAdj, rr.overall.VAR.guard.pVal);
eq('guardrail verdict unchanged by correction',
  AB.analyze.verdictOf(rr.overall.VAR.guard, true), rr.overall.VAR.guard.sig);
eq('success metric corrected', rr.overall.VAR.win_a.corrected, true);
ok('adjusted p >= raw p for success metric',
  rr.overall.VAR.win_a.pAdj >= rr.overall.VAR.win_a.pVal - 1e-12,
  rr.overall.VAR.win_a.pAdj + ' vs ' + rr.overall.VAR.win_a.pVal);
ok('raw p is preserved alongside the adjusted one',
  isFinite(rr.overall.VAR.win_a.pVal) && rr.overall.VAR.win_a.sig !== undefined);

// Alpha must never be divided, whatever the correction.
eq('alpha untouched by correction', rr.config.alpha, 0.05);

// Two arms x three success metrics = family of 6.
var roleData2 = { headers: roleData.headers, rows: roleData.rows.map(function (r) {
  return r.slice();
}) };
roleData2.rows.forEach(function (r, i) {
  if (r[1] === 'VAR' && i % 4 === 1) r[1] = 'VAR2';
});
var rr2 = AB.analyze.run(roleData2, roleCfg);
eq('family spans arms x success metrics', rr2.correction.overallFamilyN,
  rr2.treatments.length * 3);

// 'none' must leave every verdict exactly as the raw test found it.
var rrNone = AB.analyze.run(roleData,
  Object.assign({}, roleCfg, { correction: 'none', correctionForVerdict: true }));
['win_a', 'win_b', 'win_c', 'guard'].forEach(function (m) {
  eq('correction=none keeps raw verdict for ' + m,
    AB.analyze.verdictOf(rrNone.overall.VAR[m], true), rrNone.overall.VAR[m].sig);
  eq('correction=none marks nothing corrected for ' + m,
    rrNone.overall.VAR[m].corrected, false);
});

// Cumulative points are deliberately left raw — sequential, not multiplicity.
var otCfg = Object.assign({}, roleCfg, { dateCol: null });
ok('over-time absent without a date column', AB.analyze.run(roleData, otCfg).overTime === null);

// ── EXP platform mode ──
var expCfg = Object.assign({}, roleCfg, { correction: 'exp', correctionForVerdict: true });
expCfg.metrics = [
  { name: 'win_a', kind: 'binary', role: 'success' },
  { name: 'win_b', kind: 'binary', role: 'success' },
  { name: 'win_c', kind: 'binary', role: 'monitoring' },
  { name: 'guard', kind: 'binary', role: 'guardrail' }
];
var rrExp = AB.analyze.run(roleData2, expCfg);
var expDiv = rrExp.treatments.length * 2;
eq('EXP family = arms x success metrics (monitoring excluded)',
  rrExp.correction.overallFamilyN, expDiv);
ok('EXP without date column: no sequential adjustment',
  rrExp.correction.sequential.applied === false);
near('EXP threshold = alpha / (arms x success)', rrExp.overall.VAR.win_a.threshold,
  0.05 / expDiv, 1e-12);
eq('EXP monitoring metric not corrected', rrExp.overall.VAR.win_c.corrected, false);
eq('EXP guardrail carries its allocated decision threshold', rrExp.overall.VAR.guard.corrected, true);
near('EXP guardrail judged at raw alpha', rrExp.overall.VAR.guard.threshold, 0.05, 1e-12);
eq('EXP verdict = p below threshold',
  AB.analyze.verdictOf(rrExp.overall.VAR.win_a, true),
  rrExp.overall.VAR.win_a.unavailable ? 'unavailable' : S.expClassify(rrExp.overall.VAR.win_a,
    rrExp.overall.VAR.win_a.threshold));
eq('EXP pAdj agrees with threshold verdict',
  rrExp.overall.VAR.win_a.sigAdj,
  S.classify(rrExp.overall.VAR.win_a.pAdj, rrExp.overall.VAR.win_a.absDiff, 0.05));

section('rendered output reflects the correction');
/* Segment column and guardrail note only exist in the rendered markup, so they
 * need a render assertion — the numeric tests above cannot reach them.
 * Segment value is deliberately decoupled from the arm: if it tracked the arm,
 * every segment would hold one arm only and all rows would be dropped. */
var segData = AB.csv.parse('date_key,unit,variant,country,win,win2,guard\n');
(function () {
  var rows = [];
  for (var i = 0; i < 2400; i++) {
    var arm = ['CONTROL', 'VAR'][i % 2];
    var country = ['ID', 'SG', 'MY', 'TH'][Math.floor(i / 2) % 4];
    var day = '2026-06-' + (10 + Math.floor(i / 8) % 5);
    rows.push([day, 'u' + i, arm, country,
      (arm === 'VAR' ? i % 4 === 0 : i % 9 === 0) ? 1 : 0,
      (arm === 'VAR' ? i % 8 === 0 : i % 9 === 0) ? 1 : 0,
      (arm === 'VAR' ? i % 6 === 0 : i % 7 === 0) ? 1 : 0]);
  }
  segData.rows = rows;
})();

// Two success metrics so the overall family is genuinely > 1 — with a single
// arm and a single success metric there is nothing to correct, and the card
// would (correctly) show no adjusted p at all.
var segCfg = {
  unitCol: 'unit', variantCol: 'variant', dateCol: 'date_key', controlName: 'CONTROL',
  segmentCols: ['country'], alpha: 0.05,
  metrics: [
    { name: 'win', kind: 'binary', role: 'success' },
    { name: 'win2', kind: 'binary', role: 'success' },
    { name: 'guard', kind: 'binary', role: 'guardrail' }
  ],
  correction: 'bh', correctionForVerdict: true
};

var segRes = AB.analyze.run(segData, segCfg);
eq('segment rows built for all four countries',
  segRes.segments.VAR.country.win.length, 4);
eq('segment family size is the segment count',
  segRes.correction.segmentFamilyN.VAR.country.win, 4);
eq('overall family is arms x success metrics, guardrail excluded',
  segRes.correction.overallFamilyN, 2);
eq('guardrail segment rows uncorrected',
  segRes.segments.VAR.country.guard.every(function (r) { return !r.corrected; }), true);

var segHtml = AB.render.renderAll(segRes, { fileName: 'seg.csv', smallN: 100 });
eq('one "p adj" column per corrected success table',
  (segHtml.match(/<th class="r">p adj<\/th>/g) || []).length, 2);
ok('guardrail table states the base alpha', /Guardrail uses base &alpha; = 0\.05/
  .test(segHtml));
ok('note states alpha is not divided', /The base &alpha; stays fixed/
  .test(segHtml));
ok('KPI cards show an adjusted p', /p<sub>adj<\/sub>/.test(segHtml));
ok('over-time panel disclaims the correction',
  /Use these raw p-values to inspect trends/.test(segHtml));
ok('rendered output free of undefined/NaN', !/undefined|>NaN<|NaN%/.test(segHtml));

// EXP mode on the dated, segmented data: 5 dates, GST applies.
var segExp = AB.analyze.run(segData, Object.assign({}, segCfg, { correction: 'exp' }));
var sq = segExp.correction.sequential;
eq('EXP GST: one look per date', sq.looks, 5);
eq('EXP GST: planned defaults to data span', sq.plannedDays, 5);
near('EXP GST: final look threshold from the 5-look plan', sq.current,
  0.05, 1e-12);
near('EXP success allocates before spending', segExp.overall.VAR.win.threshold,
  S.expThresholds(5, 0.05 / 2, 5)[4], 1e-12);
eq('EXP segment divisor = arms x success x dimension values',
  segExp.correction.segmentFamilyN.VAR.country.win, 1 * 2 * 4);
near('EXP segment threshold', segExp.segments.VAR.country.win[0].threshold, S.expThresholds(5, 0.05 / 8, 5)[4], 1e-12);
var otPts = segExp.overTime.results.VAR.win;
ok('EXP over-time thresholds rise with each look',
  otPts.every(function (p, i) { return i === 0 || p.threshold > otPts[i - 1].threshold; }));
ok('EXP over-time guardrail uses sequential spending',
  segExp.overTime.results.VAR.guard.every(function (p) { return p.corrected; }));

var segExpLong = AB.analyze.run(segData,
  Object.assign({}, segCfg, { correction: 'exp', plannedDays: 20 }));
eq('EXP planned 20 days', segExpLong.correction.sequential.plannedDays, 20);
ok('EXP early in the plan is stricter than at the end',
  segExpLong.correction.sequential.current < sq.current);
var segExpShort = AB.analyze.run(segData,
  Object.assign({}, segCfg, { correction: 'exp', plannedDays: 3 }));
eq('EXP preserves the configured plan after planned end', segExpShort.correction.sequential.plannedDays, 3);
ok('EXP plan is not silently changed', !segExpShort.correction.sequential.extended);

var expHtml = AB.render.renderAll(segExp, { fileName: 'seg.csv', smallN: 100 });
ok('EXP card shows threshold', /threshold = /.test(expHtml));
ok('Sequential segment note states the table threshold', /Adjusted threshold: <strong>/.test(expHtml));
ok('Sequential over-time note explains alpha spending', /daily alpha spending/.test(expHtml));
ok('Results do not mention the source platform', !/\bEXP\b|\bETL\b/.test(expHtml));
ok('EXP render free of undefined/NaN', !/undefined|>NaN<|NaN%/.test(expHtml));
var expRows = AB.export.flattenAll(segExp);
ok('Exported model names do not mention the source platform',
  expRows.every(function (r) { return !/\bEXP\b/.test(r.model); }));
ok('EXP export carries threshold on corrected rows', expRows.every(function (r) {
  return r.correction !== 'exp' || (r.threshold !== '' && r.threshold <= r.alpha + 1e-12);
}));

// With the correction off, neither the column nor the adjusted line appears.
var offHtml = AB.render.renderAll(
  AB.analyze.run(segData, Object.assign({}, segCfg, { correction: 'none' })),
  { fileName: 'seg.csv', smallN: 100 });
eq('no "p adj" column when correction is off',
  (offHtml.match(/<th class="r">p adj<\/th>/g) || []).length, 0);
ok('no adjusted p line when correction is off', !/p<sub>adj<\/sub>/.test(offHtml));
ok('correction=none is stated explicitly', /Correction is off\. Verdicts use raw p-values/.test(offHtml));

// ── CSV parsing ─────────────────────────────────────────────────────────────
section('CSV parsing');
var p = AB.csv.parse('a,b,c\r\n1,"he said ""hi"", ok",2\r\n3,plain,4\n');
eq('quoted field with escaped quotes', p.rows[0][1], 'he said "hi", ok');
eq('CRLF handled', p.rows.length, 2);
eq('BOM stripped', AB.csv.parse('﻿x,y\n1,2').headers[0], 'x');
eq('blank trailing line dropped', AB.csv.parse('x,y\n1,2\n\n').rows.length, 1);
eq('ragged row padded', AB.csv.parse('x,y,z\n1,2\n').rows[0].length, 3);
eq('boolean true -> 1', AB.csv.toNumber('true'), 1);
eq('boolean false -> 0', AB.csv.toNumber('false'), 0);
eq('blank -> 0', AB.csv.toNumber(''), 0);

// ── unit-level aggregation edge cases ───────────────────────────────────────
section('unit-level aggregation');
var edge = AB.csv.parse([
  'date_key,unit,variant,seg,bin,cont',
  // The case this tool exists for: no conversion on the 20th, conversion on the 21st.
  '2026-06-20,u1,CONTROL,B2C,0,5',
  '2026-06-21,u1,CONTROL,B2C,1,7',
  // Segment collision with the LATER date listed first — earliest must still win.
  '2026-06-21,u2,CONTROL,Metasearch,0,1',
  '2026-06-20,u2,CONTROL,B2C,0,2',
  '2026-06-20,u3,VAR,B2C,1,3',
  // Contaminated: same unit under two variants.
  '2026-06-20,x1,CONTROL,B2C,1,4',
  '2026-06-21,x1,VAR,B2C,1,4'
].join('\n'));

var cfgEdge = {
  unitCol: 'unit', variantCol: 'variant', dateCol: 'date_key',
  segmentCols: ['seg'],
  metrics: [{ name: 'bin', kind: 'binary' }, { name: 'cont', kind: 'continuous' }]
};
var col = AB.aggregate.collapseToUnits(edge, cfgEdge);
var byUnit = {};
col.units.forEach(function (u) { byUnit[u.unit] = u; });

eq('binary metric takes MAX across dates', byUnit.u1.values.bin, 1);
eq('continuous metric takes SUM across dates', byUnit.u1.values.cont, 12);
eq('multi-date unit counted', byUnit.u1.nDates, 2);
eq('segment from earliest date, not file order', byUnit.u2.segments.seg, 'B2C');
eq('contaminated unit excluded by default', byUnit.x1, undefined);
eq('excludedUnits populated', col.excludedUnits.has('x1'), true);
eq('unitsOut counts analysed units only', col.diagnostics.unitsOut, 3);
eq('contaminated counted in diagnostics', col.diagnostics.contaminatedUnits, 1);
eq('segment collision counted per unit', col.diagnostics.segmentCollisionUnits, 1);

var cfgInc = Object.assign({}, cfgEdge, { includeContaminated: true });
var colInc = AB.aggregate.collapseToUnits(edge, cfgInc);
eq('contaminated unit included when opted in', colInc.diagnostics.unitsOut, 4);
eq('included contaminated assigned earliest-date variant',
  colInc.units.filter(function (u) { return u.unit === 'x1'; })[0].variant, 'CONTROL');

// ── continuous metric consistency ───────────────────────────────────────────
section('continuous metric sumSq consistency');
var contCfg = {
  unitCol: 'unit', variantCol: 'variant', dateCol: 'date_key', segmentCols: [],
  metrics: [{ name: 'cont', kind: 'continuous' }]
};
var cc = AB.aggregate.collapseToUnits(edge, contCfg);
var cumc = AB.aggregate.buildCumulativeSeries(edge, contCfg, cc.excludedUnits);
cumc.variants.forEach(function (v) {
  var arr = cumc.series.cont[v], last = arr[arr.length - 1];
  var n = 0, s = 0, ss = 0;
  cc.units.forEach(function (u) {
    if (u.variant !== v) return;
    n++; s += u.values.cont; ss += u.values.cont * u.values.cont;
  });
  eq('cumulative n ' + v, last.n, n);
  near('cumulative sum ' + v, last.sum, s, 1e-12);
  near('cumulative sumSq ' + v, last.sumSq, ss, 1e-12);
});

// ── report ──────────────────────────────────────────────────────────────────
console.log('\n' + (fail === 0
  ? 'ALL PASS — ' + pass + ' assertions'
  : fail + ' FAILED, ' + pass + ' passed'));
process.exit(fail === 0 ? 0 : 1);
