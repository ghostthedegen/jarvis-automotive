# Live-data CSV import

How JARVIS reads a recorded OBD/live-data CSV, what it calculates from it, and
what has to be checked once a genuine XTOOL IP919 Pro export is available.

**No real XTOOL live-data export has been tested.** Every file used so far is
simulated: `public/samples/xtool-ip919-sample-livedata.csv` (BMW, labelled
sample), `public/samples/ford-focus-livedata-test.csv` (our simulated Ford
Focus recording) and the synthetic files in `evals/cases/live/`. The importer
is built to read many layouts instead of assuming any one of them is XTOOL's.

## What is read

Code: `src/lib/scan/series.ts`, called from `src/lib/scan/parse.ts`.

| Part | Accepted |
|---|---|
| Delimiter | `,` `;` or tab, detected from the first 20 lines |
| Encoding | UTF-8, UTF-16 (with BOM), Windows-1252 |
| Time column heading | `Time`, `Timestamp`, `Elapsed`, `Sample time`, `t`, with an optional unit: `Time (s)`, `Time_s`, `Time [ms]`, `Time_min` |
| Time values | elapsed numbers; `hh:mm:ss(.fff)`; `mm:ss.f`; `YYYY-MM-DD hh:mm:ss` / ISO `T…Z`; `DD/MM/YYYY hh:mm:ss` (time part only, as day/month order is unknown) |
| Units | in brackets `Boost (kPa)`, `Boost [kPa abs]`; as an underscore suffix `MAP_Actual_mbar_abs`, `Vehicle_Speed_kmh`, `MAF_g_per_s`; trailing after a space when unambiguous `Boost kPa`; on a row of their own under the headings; inside the cells `850 rpm` |
| Layout | wide (one column per channel) or long (`Time, Parameter, Value, Unit`, one reading per row) |
| Metadata | VIN, make, model, codes, customer rows: as before (`parse.ts`), in any order around the table |

A heading's unit is taken only when it is one we recognise. Single letters
(`A`, `C`, `V`, `s`) count only where the name settles it: `Coolant_Temp_C` is
°C, but `Sensor_A` and `Bank_C` have no unit. `(actual)` stays part of the
name.

### Absolute and gauge pressure

A pressure is **absolute** or **gauge** only when its heading says so (`abs`,
`absolute`, `psia`, `gauge`, `gage`, `rel`, `psig`). Otherwise it is reported as
*not stated*, and Claude is told not to assume either. It is never inferred from
the values, such as a reading near 1013 hPa at idle. Absolute and gauge channels
are never subtracted from each other, because that would need barometric
pressure. Nor is a stated channel compared with one whose heading says nothing,
because they may not be on the same reference. Two unstated channels are
compared, and the comparison says that neither states a reference. When the reference is unstated, "record barometric pressure" is
suggested.

Pressure units convert between each other (kPa, hPa, mbar, Pa, bar, psi, inHg,
mmHg) using physical constants only, so requested in kPa can be compared with
actual in hPa. Other unit mismatches are refused, with the reason given.

### Damaged and incomplete files

Nothing is filled in. Every problem is listed in the case's extraction notes:

- A unit printed with a reading — in the cell (`850 rpm`, `1.2 bar abs`,
  `17 psig`) or in a long-format Unit column — belongs to that reading. The
  channel's unit is the heading's, or with none the first unit the readings
  give. A reading in another unit is **converted** when that is exact
  (pressure, °F/°C, mph/km/h, mV/V, mA/A, kg/h/g/s, time), listed in the notes
  with the rule used, and its printed form is kept (the Live Data table shows
  it beside the converted number).
- Pressure converts only between readings that state the same reference, or
  where neither states one. Absolute against gauge, or a stated reference
  against none, is **not** converted: absolute and gauge differ by the
  atmospheric pressure, which no export gives. Those readings are left off the
  graph, counted as missing and reported, never mixed in.
- Units that do not convert (AFR and lambda, mg/stroke and g/s, ° and °CA) and
  units we do not recognise are left out the same way. So are readings with no
  unit in a channel whose other readings give two different units, since
  which one they are in is unknown. When the others all give one unit, a
  reading with none is read as that unit, and the notes say so.
- An empty cell, or text such as `---` or `N/A`, is a **missing sample**. It is
  shown as a gap in the line, as a tick on the graph, and by row number.
- A row whose time cannot be read, but whose cells are readings or no-value
  marks, is **left out**, its row number is listed, and the recording carries
  on. In a long-format table, a reading with no readable time and a second
  reading of the same parameter at the same timestamp are also left out and
  listed. The first reading is always kept.
- A row shorter than the headings (a file cut off mid-write) keeps what it has.
  The rest is counted as missing.
- Time going backwards, repeated timestamps, a midnight rollover and a date
  change are each noted.
- A time column with no unit keeps its numbers as printed. They are not assumed
  to be seconds.
- A recording over 250,000 cells is cut to fit browser storage, and says how
  many samples it kept out of how many. Graphs and pattern detection see only
  the kept samples. Each channel's summary (count, min, max, last value) still
  covers every sample in the file.
- ISO timestamps with an offset (`+01:00`, `Z`) are converted with that
  offset applied.

## What is calculated

Code: `src/lib/scan/analysis.ts`. These are pure functions, tested in
`src/lib/scan/live.test.ts` with expected values worked out by hand from the
fixtures. None of the thresholds is a manufacturer specification.

| Pattern | Rule |
|---|---|
| Rise / drop | The signal turns back by ≥ 15% of its observed range from its last peak or trough. Channels whose whole range is ≤ 2 steps of their own resolution have none. |
| Spike | One sample above or below both neighbours by > max(4 × typical step, 5% of range). The typical step is 1.4826 × median \|Δ\|. Of two adjacent candidates, only the larger counts. |
| Trend | Least-squares line with R² ≥ 0.6 that changes by ≥ 30% of the range. A rise-and-fall is not a trend. |
| Timing gap | A step between timestamps of more than 3 × the median step. |
| Requested vs actual | Channels are paired by name: *requested / specified / commanded / desired / target* against *actual / measured*, with the same base name. The figures are actual − requested at every sample with both, plus the worst shortfall and worst excess and their rows. |
| Sustained deviation | \|actual − requested\| > max(N% of requested, 2% of the observed range) for at least T. By default N = 10% and T = 1 s; both can be changed in the Live Data tab. A missing sample or a timing gap breaks a run. |
| When RPM rose | For each RPM rise: every other channel's value at the first and last sample of the rise. Also the Pearson correlation with RPM over the whole recording. |
| Record next | Generated only from what the file lacks: barometric pressure when absolute/gauge is unstated, the requested or actual counterpart of an unpaired channel, RPM, re-recording without dropouts, a time unit, a longer recording. |

## What Claude is given

`src/lib/scan/liveContext.ts` writes the results above, the recorded samples
(every row when they fit in 2,400 cells; otherwise every k-th row plus the rows
the events point to, labelled as thinned), and which channels and time window
are on the graph. The block states its own rules: quote these figures; a pattern
is a measured abnormality, never a confirmed fault; the thresholds are not
specifications; absolute or gauge only where stated; a channel not listed was
not recorded. A fault is confirmed only by a test result or a confirmed finding
the technician records in the case, as before.

## Checklist for a genuine XTOOL IP919 Pro export

Export a recording from the tool, ideally the same session as CSV and as PDF,
with a known event in it (for example a full-throttle pull). Import it, then
check:

1. **It imports at all.** If it is refused, keep the file: the layout needs
   adding.
2. **Delimiter and decimals.** Check whether decimals use `.` or `,`. A
   semicolon file with decimal commas is read; a value such as `1,234` is
   ambiguous (thousands or decimal) and must be checked against the tool's
   screen.
3. **Encoding.** Degree signs (°C) and µ survive. If they appear as `Â°`, the
   encoding was guessed wrong.
4. **Time column.** Find which heading XTOOL uses and whether it gives a unit.
   Seconds, milliseconds or clock time? Is it time since the start of the
   recording, or the time of day? Does `Time` in the Live Data tab match the
   recording length shown on the tool?
5. **Units.** For every channel, compare the unit shown in the Live Data tab
   with the tool's screen. Look for any heading that came through with
   *no unit*, and check whether XTOOL puts units in a separate row or in the
   cells.
6. **Absolute vs gauge.** Check whether XTOOL labels boost/MAP/fuel-rail
   pressures as absolute or gauge anywhere in the CSV, and if so, how. If it
   never says, every pressure stays *not stated*, which is correct.
7. **Requested/actual naming.** Check whether XTOOL's names pair up, e.g.
   "specified" / "actual", "desired" / "actual" or "nominal value". If a pair
   is listed under *Worth recording next* as unpaired, add the word to `REQ` /
   `ACT` in `analysis.ts`.
8. **Sample spacing.** Is the median step the tool's sampling rate? Are gaps in
   the recording real, or an export artefact?
9. **Missing values.** Check what XTOOL writes for a PID that did not respond:
   empty, `---`, `N/A` or `0`. A `0` would be read as a real zero, so check this.
10. **Size.** How many channels × samples does a typical recording have, and is
    it cut by the 250,000-cell limit?
11. **Metadata.** Check whether the CSV carries the VIN, vehicle and codes, or
    only the samples. If it has only samples, use *Add recording to this case*
    on the scan's case.
12. **Spot-check numbers.** Pick three rows and compare every value with the
    tool's own graph or table. Hover the graph to read row numbers.

Add the export, with personal details removed, as a fixture and add a test for
its layout before relying on it.
