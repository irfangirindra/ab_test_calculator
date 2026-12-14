# A/B Test Calculator

Compare experiment variants on conversion and continuous metrics, check traffic
allocation, and see how results change over time or across segments. The
calculator runs in your browser and processes CSV files locally. It requires no
installation, build step, or server.

## Quick start

1. Open [`index.html`](index.html) in your browser and choose **Open CSV**.
2. Confirm the unit ID, variant, and control variant. Select an optional date
   column for cumulative results and segment columns for breakdowns.
3. Choose your metrics and assign each a role. Metrics start as monitoring.
   Mark decision metrics as success or guardrail.
4. Set the expected traffic split and correction method, then choose **Run
   analysis**.

## CSV format

Each row needs a unit ID and variant. Add metric columns to run an analysis, a date
column for cumulative results, and segment columns for breakdowns.

```csv
date,unit,variant,device,converted,revenue
2026-06-08,101,control,desktop,0,0
2026-06-09,101,control,desktop,1,25
2026-06-09,102,treatment,mobile,1,30
```

Review the detected columns and select your metrics and roles before running the
analysis. Binary metrics (0/1 or true/false) count a unit as converted if it
converted on any row. Continuous metrics sum values across rows for each unit.
Segments use each unit's earliest date. The calculator excludes units that
appear in multiple variants by default. Enable the corresponding setting to
include them using their earliest assignment.

## Statistical methods

The sample ratio mismatch check uses a chi-square test to compare observed and
expected assignment. Set the expected traffic split to match the experiment plan.

### Sequential correction (default)

This method combines Bonferroni allocation with daily O’Brien–Fleming-style alpha
spending. It uses compressed logistic regression for binary metrics and OLS
with HC0 standard errors for continuous metrics. Relative confidence intervals
use the delta method.

- Success metrics share alpha across treatment arms, success metrics, and segment values.
- Guardrails share alpha across treatment arms and segment values.
- Monitoring metrics are informational.

Set the planned duration, experiment start date, and first analysis day to match
the experiment design. Blank start and duration use the CSV date range. The
calculator assumes consecutive daily looks from the first analysis day, including
dates missing from the CSV. Without a date column it uses fixed-look allocation.
If the data extend past the planned duration, the calculator keeps the original
plan.

With corrected verdicts enabled, a result is significant when its p-value meets
the allocated threshold or its relative confidence interval excludes zero. In
the CSV, `p_adjusted` scales the p-value as `p × base alpha / threshold`.
Regression inference requires more than 30 total units, nonzero variance, and,
for binary metrics, both successes and failures in each arm.

### Fixed-look methods

These methods use a two-proportion z-test for binary metrics and Welch’s t-test
for continuous metrics. Benjamini–Hochberg and Bonferroni adjust p-values for
success metrics. The overall family includes each treatment arm and success
metric. For segments, the family includes the segment values in each treatment,
segment column, and metric table. Over-time p-values are raw and serve as
diagnostics. Select **None** to use raw p-values for overall and segment verdicts.

## Results and exports

- **Data checks** show assignment balance, unit counts, and exclusions.
- **Overall results** show lift, confidence intervals, p-values, and verdicts.
- **Significance over time** shows cumulative results through each date.
- **Segments** show exploratory results for each selected breakdown.

Copy overall or segment results as TSV, download all rows as CSV, or save a
standalone HTML report. The CSV includes the raw significance, adjusted
significance where applicable, and displayed verdict. The machine-readable
`correction` value for the Sequential option is `exp`.

## Project layout

- [`index.html`](index.html) is the browser entry point.
- [`css/`](css/) contains the app styles.
- [`js/`](js/) handles CSV parsing, unit aggregation, statistical analysis,
  rendering, and exports.
- [`test/run-tests.js`](test/run-tests.js) runs the regression suite.

## Tests

```sh
node test/run-tests.js
```

Run the suite with Node.js. It covers statistical distributions, estimators,
aggregation, correction families, rendering, and exports.
