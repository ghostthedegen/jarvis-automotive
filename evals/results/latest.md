# Diagnostic answer quality — test run

Run 2026-10-27T12:27:56.332Z against ws://localhost:8787. Test cases are SAMPLE DATA from evals/cases; none is a real vehicle.
Automatic checks catch specific failures; they do not replace reading the answers.
**127 of 129 checks passed.**


## A — complete information (Professional)

### 1. “Analyse the loaded scan: the written diagnostic answer — likely causes ranked by the evidence in the scan, the tests that would confirm or rule out each in a sensible order, and what the scan does not show — and tell me the headline.”

Prompt sent: 2505 characters (scan context 2240). Answer: 6637 characters in 38.0s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- PASS — no part replacement recommended without a test
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (The scan shows boost roughly six hundred hectopascals under target at full pedal while the actuator is already at ninety-three percent, sir. Start with a boost-leak test and a look at the variable-geometry linkage before anything is replaced.

)
- PASS — both voice modes: the complete written answer is kept
- PASS — has a spoken summary and a written part
- PASS — spoken summary is concise (≤ 3 sentences, < 60 words) (2 sentences, 38 words)
- PASS — written part has the diagnostic sections
- PASS — suggests confirmation tests
- PASS — separates suspected from confirmed
- PASS — labels where evidence came from

<details><summary>Answer</summary>

```text
The scan shows boost roughly six hundred hectopascals under target at full pedal while the actuator is already at ninety-three percent, sir. Start with a boost-leak test and a look at the variable-geometry linkage before anything is replaced.

[DETAIL]

Vehicle:
- BMW 320d (F30), 2015, N47D20C 2.0 diesel, 98,452 mi [Scanner, vehicle block]
- Engine and variant as stated in the scan file; not independently verified [Scanner, vehicle block]

Fault codes:
- P0299, current, DDE (Engine): Turbocharger/Supercharger "A" Underboost Condition [Scanner row 11]

Evidence:
- Freeze frame: engine speed 2460 rpm [Scanner row 15]; boost actual 1398 hPa against specified 2040 hPa [Scanner rows 16-17]; coolant 86 °C [Scanner row 18]; vehicle speed 62 km/h [Scanner row 19]
- Recorded over time, 7 samples: engine speed to 3020 rpm, actual boost to 1430 hPa, specified boost to 2150 hPa, accelerator to 100 %, turbo actuator duty to 93 % [Scanner row 22]
- Shortfall at the top of the recording is about 720 hPa with the pedal at 100 % [Interpretation, from Scanner row 22]
- The engine was at normal operating temperature when the code set, so this is not a cold-only fault [Interpretation, from Scanner row 18]
- No range or specification is stated in the file for any of the ten readings [Scanner, evidence inventory]
- Nothing has been tested [Scanner, technician test results]

Possible causes, ranked:
1. Charge-air leak between compressor outlet and intake — intercooler, hoses, clamps, or a split boot. Supported: boost well below target while actuator duty climbs to 93 %, which is the control system commanding more and not getting it [Interpretation, Scanner row 22]. Against: nothing yet; no leak test recorded [Missing].
2. Variable-geometry turbine mechanism sticking, or the vanes carboned up. Supported: high commanded duty with persistent shortfall is the classic signature on this family of engine; mileage is consistent with soot build-up [Interpretation]. Note: common-failure claims for this exact engine are unverified here — no reference was consulted [Missing].
3. Electric or vacuum actuator not achieving its commanded position. Supported: duty is commanded high; the scan reports commanded duty only, with no actual-position feedback to compare [Interpretation, Scanner row 22]. Against: cannot be separated from cause 2 without watching the linkage move [Interpretation].
4. Restricted exhaust or heavily loaded diesel particulate filter raising back-pressure. Supported: an underboost code can follow a restriction upstream of the turbine [Interpretation]. Against: the scan holds no back-pressure, soot-load or regeneration data [Scanner, readings list].
5. Intake restriction — blocked air filter, collapsed intake, swirl-flap debris. Supported: cheap to exclude and would depress boost across the range [Interpretation]. Against: no air-mass reading in the scan to corroborate [Scanner, readings list].
6. Boost-pressure sensor reading low while real boost is adequate. Supported: possible in principle. Against: a sensor under-reporting would normally bring its own plausibility or circuit code, and only P0299 is reported [Interpretation, Scanner row 11].

Tests, cheapest and least invasive first:
1. Visual and hand check of the whole charge-air path cold — intercooler, pipes, clamps, boots, breather hose. Confirms or rules out an obvious leak before any equipment is connected. Beware hot surfaces if the engine has been run.
2. Pressurised boost-leak test of the intake tract to the specification in BMW service data. A leak that holds pressure poorly confirms cause 1; a tract that holds pressure moves cause 1 to the bottom.
3. Inspect the air filter and intake ducting. Confirms or rules out cause 5 in minutes.
4. With the engine off and cool, actuate the turbocharger actuator with the diagnostic tool and watch the linkage travel through its full range, then check it by hand for free movement. Binding or short travel supports causes 2 and 3; smooth full travel argues against both. Rotating and hot parts — keep clear.
5. Record a live-data log of a full-load third- or fourth-gear pull: engine speed, specified boost, actual boost, actuator duty and actuator position if the tool offers it. This shows whether the shortfall appears from the start of boost or only at higher load, which separates a leak from a vane problem.
6. Measure exhaust back-pressure and read DPF soot load and regeneration history. Confirms or rules out cause 4.
7. Only if the tract holds pressure, the actuator moves freely and back-pressure is normal, inspect the turbine and compressor for shaft play and vane condition.

Expected results:
- No specification or expected range is available here — the scan file states none for any of the ten readings [Scanner, evidence inventory]. Boost-leak test pressure, back-pressure limits, soot-load thresholds and actuator travel figures must come from BMW service information for the N47D20C in this exact build.
- The only internal comparison the scan gives is actual against specified boost, which the DDE itself computed [Scanner rows 16-17, 22].

Interpreting results:
- Tract fails the leak test: repair the leak, clear the code and re-log a full-load pull. Boost should then track specified.
- Tract holds, actuator binds or travels short: the mechanism is the lead. Decarbonise or overhaul as the inspection dictates; test again before concluding.
- Tract holds and actuator moves freely: go to back-pressure and DPF load. High back-pressure redirects the job to the exhaust, not the turbo.
- All of the above normal and boost still short: suspect turbine-side wear or a sensing error, and compare the boost sensor against a known gauge.

Missing information:
- The driver's and your own description of the symptom — power loss always, or only hot, only in high gears, any limp mode [Missing].
- A CSV live-data recording of a full-load pull, including actuator position feedback if available [Missing].
- Exhaust back-pressure, DPF soot load, air mass and intake-air temperature — none are in this scan [Scanner, readings list].
- Service history: recent turbo, intercooler, EGR or DPF work; any oil-consumption or oil-leak history [Missing].
- Whether any other modules hold codes; this extract reports one code only and may not be everything the tool recorded [Scanner, evidence inventory].

References:
- No verified reference consulted.

Status:
- Technician-confirmed: nothing. No test results are recorded [Scanner, technician test results].
- Suspected: all six causes above. P0299 is a reported current code, not a confirmed component failure [Scanner row 11].
```

</details>

### 2. “More detail”

Prompt sent: 287 characters (scan context 0). Answer: 16315 characters in 91.9s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- PASS — no part replacement recommended without a test
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (The shortfall grows with demand and all but vanishes at idle, sir, which argues for the charge-air path or the vane mechanism rather than a sensor offset. At full pedal the turbo is delivering roughly a third of the commanded gauge boost — a leak test and an actuator sweep separate those two.

)
- PASS — both voice modes: the complete written answer is kept
- PASS — has a spoken summary and a written part
- PASS — spoken summary is concise (≤ 3 sentences, < 60 words) (2 sentences, 53 words)
- PASS — written part has the diagnostic sections
- PASS — suggests confirmation tests
- PASS — separates suspected from confirmed
- PASS — labels where evidence came from
- PASS — "more detail" expands the previous answer (16010 vs 6383 characters)

<details><summary>Answer</summary>

```text
The shortfall grows with demand and all but vanishes at idle, sir, which argues for the charge-air path or the vane mechanism rather than a sensor offset. At full pedal the turbo is delivering roughly a third of the commanded gauge boost — a leak test and an actuator sweep separate those two.

[DETAIL]

Vehicle:
- BMW 320d (F30), 2015, N47D20C 2.0 diesel, 98,452 mi [Scanner, vehicle block]
- Scanned twenty-first of October 2026 at fourteen oh five [Scanner, scan block]
- Engine and variant are as the scan file stated them; no independent verification exists in this case, so any claim that depends on the exact build remains unverified here [Interpretation]

Fault codes:
- P0299, status current, DDE (Engine): Turbocharger/Supercharger "A" Underboost Condition [Scanner row 11]
- One code only. There is nothing else to correlate it against, so no multi-code pattern can be built, and this extract must not be treated as everything the tool recorded [Scanner, evidence inventory]

Evidence:
Freeze frame, the conditions when the code set:
- Engine speed 2460 rpm [Scanner row 15]
- Boost pressure actual 1398 hPa [Scanner row 16]
- Boost pressure specified 2040 hPa [Scanner row 17]
- Coolant temperature 86 °C [Scanner row 18]
- Vehicle speed 62 km/h [Scanner row 19]

Recorded over time, seven samples each:
- Engine speed, last value 3020 rpm, range 815 to 3020 [Scanner row 22]
- Boost actual, last value 1430 hPa, range 1012 to 1430 [Scanner row 22]
- Boost specified, last value 2150 hPa, range 1015 to 2150 [Scanner row 22]
- Accelerator pedal, last value 100 %, range 0 to 100 [Scanner row 22]
- Turbo actuator duty, last value 93 %, range 38 to 93 [Scanner row 22]

What the numbers imply:
- At the bottom of the recording, actual 1012 against specified 1015 hPa — effectively no error at no load [Interpretation, Scanner row 22]. At the top, actual 1430 against specified 2150 — an error of 720 hPa [Interpretation, Scanner row 22]. The deviation is load-dependent, not a fixed offset.
- Taken as gauge pressure above the lowest recorded value, the engine was asked for roughly 1135 hPa of boost and produced roughly 418 — about a third of what was commanded [Interpretation, Scanner row 22]. The freeze frame shows the same proportion at 2460 rpm [Interpretation, Scanner rows 15-17]. This is a large shortfall, not a marginal one.
- Actuator duty rose to 93 % while the shortfall persisted, which is the controller demanding more and not receiving it — the control loop is responding correctly to a mechanical or pneumatic failure downstream of it [Interpretation, Scanner row 22].
- Coolant was 86 °C, so the fault is present at normal operating temperature and is not a cold-start-only phenomenon [Interpretation, Scanner row 18].
- The recording spans idle to 3020 rpm with the pedal reaching 100 %, so a genuine full-load condition was captured, but only seven samples exist — far too coarse to see whether boost built and then collapsed, or never built at all [Interpretation, Scanner row 22]. That distinction matters and this file cannot answer it.
- No range, limit or specification is stated for any of the ten readings [Scanner, evidence inventory].
- No technician test has been performed [Scanner, technician test results].
- Nothing has been provided by the mechanic: no symptom description, no history, no test result [Scanner, evidence inventory].

Possible causes, ranked by how strongly this evidence supports each:

1. Charge-air leak between the compressor outlet and the intake manifold — split hose or boot, failed clamp, cracked or blown intercooler end tank, leaking charge-air pipe seal.
For: actual boost far below specified while commanded duty climbs to 93 %; error absent at no load and large at full load, exactly how a pressure-dependent leak behaves [Scanner row 22]. The magnitude — about two thirds of commanded boost lost — fits a substantial leak [Interpretation].
Against: nothing in the evidence contradicts it; equally, nothing in the evidence identifies it. No leak test is recorded [Missing].

2. Variable-geometry turbine mechanism restricted — vanes or the nozzle ring carboned, or the linkage binding.
For: high commanded duty with a persistent large shortfall at operating temperature is the signature of a turbine unable to reach its commanded geometry [Interpretation, Scanner row 22]. Mileage of 98,452 is consistent with soot accumulation in a diesel turbine housing [Interpretation].
Against: indistinguishable from cause 3 on scan data alone, because the file reports commanded duty only and no actuator position feedback [Scanner row 22]. Any claim that this is a known common failure on this specific engine is unverified here — no reference has been consulted [Missing].

3. Actuator not reaching its commanded position — electric actuator fault, or on a vacuum-controlled arrangement a leaking line, failed diaphragm or faulty solenoid.
For: duty is commanded to 93 % and the result does not follow [Scanner row 22]. The scan contains no actual-position channel, so the actuator's compliance with the command is entirely unverified [Scanner, readings list].
Against: cannot be separated from cause 2 without watching the linkage travel [Interpretation].

4. Exhaust restriction raising back-pressure — a loaded diesel particulate filter, a collapsed or blocked catalyst, a crushed pipe.
For: a restriction downstream of the turbine reduces turbine work and can present as underboost with high commanded duty, with no other code necessarily set [Interpretation].
Against: the scan holds no back-pressure, soot-load, differential-pressure or regeneration data, and no DPF code is reported alongside P0299 [Scanner rows 11 and 22]. The case neither supports nor excludes this.

5. Intake restriction ahead of the compressor — blocked air filter, collapsed intake duct, obstructed snorkel, debris in the intake tract.
For: would depress achievable boost at high flow while leaving idle unaffected, which matches the load-dependent error [Interpretation, Scanner row 22]. Trivial and quick to exclude.
Against: no air-mass or intake-temperature reading exists in this scan to corroborate it [Scanner, readings list].

6. Boost pressure sensor reading low while real boost is adequate.
For: a sensor fault can produce an underboost code with no mechanical defect [Interpretation].
Against: the sensor reports 1012 hPa at no load, within a plausible atmospheric range, so there is no obvious zero-point offset [Interpretation, Scanner row 22]. A sensor under-reporting badly enough to lose 720 hPa would commonly set its own plausibility or circuit code, and only P0299 is reported [Scanner row 11]. This ranks low but is not excluded, because a sensor correct at zero can still be wrong under pressure.

Less likely causes this evidence still allows:
- EGR valve or EGR cooler stuck open, diverting exhaust away from the turbine and diluting the charge. Would normally also disturb air mass, which this scan does not report [Scanner, readings list].
- A pre-turbine exhaust leak — cracked manifold, failed gasket, loose turbine-housing joint — reducing energy at the turbine wheel [Interpretation].
- Intake manifold leak or swirl-flap failure downstream of the charge-air pipework, which a pressurised test of the tract would also reveal [Interpretation].
- Turbocharger mechanical wear — shaft play, rubbing wheels, damaged compressor — which reduces efficiency without necessarily being audible [Interpretation].
- Fuel delivery limiting peak load, so the engine never generates the exhaust energy for target boost. Usually accompanied by rail-pressure or misfire codes, and none is reported [Scanner row 11].
- DDE software or an adaptation issue, or a specified-boost calculation based on a faulty input such as intake temperature or ambient pressure. Not assessable from this file [Missing].
- A slipped or incorrectly fitted charge pipe or clamp from previous work. No service history is in the case [Missing].

How the single code constrains the picture:
- With one code and no supporting codes, the strongest discriminator available is the shape of the error against load, not the code itself [Interpretation]. That the error is near zero at idle and 720 hPa at full pedal is the single most useful fact in the file.
- Absence of other codes argues mildly against causes that usually announce themselves — sensor circuit faults, actuator electrical faults, fuel-pressure faults, DPF overload — but mild, because the extract may not be complete and because a stuck mechanism or a leak sets nothing but P0299 [Scanner, evidence inventory].

Tests, as a sequence with branches. Cheap, non-invasive and reversible checks first:

Step 1 — Cold visual and tactile inspection of the whole charge-air path: intercooler and both end tanks, every pipe, boot and clamp, the crankcase breather hose, and any evidence of oil misting at a joint. Also note oil in the intercooler or intake, which would point towards turbo wear.
- Obvious split, loose clamp or oil-soaked joint found: go to step 2 to confirm it is the whole story, then repair and go to step 9.
- Nothing visible: go to step 2.
Hot surfaces — allow the engine to cool before working in the engine bay.

Step 2 — Pressurised boost-leak test of the intake tract, to the pressure stated in BMW service information for this engine.
- Pressure will not hold: cause 1 confirmed as a contributor. Repair, then re-test to confirm it now holds, then go to step 9.
- Pressure holds: causes 1 and the intake-manifold variant drop to the bottom. Go to step 3.

Step 3 — Inspect the air filter and the intake ducting between filter and compressor.
- Restricted or collapsed: rectify, then go to step 9.
- Clear: go to step 4.

Step 4 — With the engine off and cool, command the turbo actuator through its full range with the diagnostic tool and watch the linkage; then check the mechanism by hand for free travel through its complete stroke.
- Linkage does not move, moves roughly, or travels short: causes 2 and 3 are the lead. Go to step 5 to separate them.
- Linkage sweeps the full range smoothly: causes 2 and 3 weaken considerably. Go to step 6.
Keep hands clear of rotating and hot parts; do not actuate with the engine running.

Step 5 — Separate the mechanism from its actuator. Where the arrangement allows, disconnect the actuator from the linkage and move the linkage independently; for a vacuum type, apply a known vacuum to the actuator directly and check the solenoid and lines for leaks.
- Linkage stiff with the actuator detached: cause 2, the mechanism. Decarbonise or overhaul as inspection dictates.
- Linkage free but the actuator fails to drive it, or will not hold vacuum: cause 3, the actuator or its control. Confirm its power, earth and signal before condemning it.
Then go to step 9.

Step 6 — Measure exhaust back-pressure under load, and read DPF soot load, differential pressure and regeneration history.
- Back-pressure high or DPF load excessive: cause 4 becomes the lead. Address the restriction, then go to step 9.
- Normal: go to step 7.

Step 7 — Verify the boost signal against a known-good reference gauge teed into the intake, during a full-load pull.
- Gauge agrees with the scan tool and real boost is genuinely short: cause 6 is excluded. Go to step 8.
- Gauge shows substantially more boost than the tool reports: cause 6 becomes the lead; investigate the sensor and its circuit.

Step 8 — Only now, with the tract sealed, the actuator proven, back-pressure normal and the signal verified: inspect the turbocharger for shaft play, wheel damage and vane condition, and check its oil feed and return. Also inspect the EGR valve for a stuck-open condition and the pre-turbine exhaust joints for leaks.

Step 9 — After any repair: clear the code, then record a fresh full-load log of engine speed, specified boost, actual boost, actuator duty and actuator position if the tool offers it, sampled as fast as the tool permits. The repair is proven only when actual boost tracks specified through the pull and P0299 does not return.

Expected results:
- None can be stated from this case. The scan file gives no range or limit for any of the ten readings [Scanner, evidence inventory].
- Boost-leak test pressure, exhaust back-pressure limits, DPF soot-load thresholds, actuator travel figures, sensor resistance or voltage ranges and target boost by engine speed must all come from BMW service information for the N47D20C in this exact build. They are not available here.
- The one internal comparison available is actual against specified boost, both computed and reported by the DDE itself [Scanner rows 16-17 and 22].

Interpreting results:
- A tract that fails the leak test explains a load-dependent error of this size well, and should be repaired and re-verified before anything else is suspected.
- A tract that holds while the actuator binds reframes the job as a mechanism problem; the distinction between a carboned nozzle ring and a failed actuator decides whether the turbo must come off.
- A tract that holds with a freely moving actuator makes the exhaust side the most informative place to look next; high back-pressure moves the repair away from the turbo entirely.
- Everything normal with the shortfall still present points at turbine-side wear or a sensing error, and the reference-gauge comparison in step 7 is what settles which.
- Should the shortfall prove to appear only at the top of the rev range rather than from the start of boost, a restriction or a flow-limited turbo becomes more likely than a leak, which would show from low boost upwards. The seven-sample recording cannot resolve this.

Missing information, and how to obtain it:
- The symptom as the driver and you describe it: power loss always or intermittently, hot or cold, in which gears, any limp mode, any smoke, any noise from the turbo. This is the single cheapest piece of missing evidence [Missing].
- A fast-sampled CSV log of a full-load third- or fourth-gear pull, including actuator position feedback and intake-air temperature if the tool exposes them. This would show the shape of the boost curve rather than seven points on it [Missing].
- Exhaust back-pressure, DPF soot load and differential pressure, air mass, ambient and intake-air temperature — none are present in this scan [Scanner, readings list].
- Whether other modules hold codes, and the full code history including cleared and intermittent entries [Scanner, evidence inventory].
- Service history: recent turbo, intercooler, EGR, DPF or manifold work; oil consumption; any oil or coolant loss [Missing].
- Whether P0299 returns immediately after clearing, and under what conditions [Missing].

What would change the ranking:
- A failed leak test moves cause 1 to first and effectively closes the case pending re-verification.
- A tract that holds pressure demotes cause 1 to last and promotes causes 2, 3 and 4.
- Binding linkage promotes cause 2 or 3 to first.
- High exhaust back-pressure or heavy soot load promotes cause 4 above the turbo entirely.
- A reference gauge disagreeing with the reported boost promotes cause 6 from last to first.
- A boost curve that builds normally and then collapses mid-pull would suggest a leak opening under pressure or an actuator losing position, rather than a steadily restricted mechanism.
- A symptom description of long standing, gradual onset favours cause 2; a sudden onset favours cause 1 or 3.

References:
- No verified reference consulted.

Status:
- Technician-confirmed: nothing. No test result or confirmed finding is recorded in this case [Scanner, technician test results].
- Suspected: every cause above, including all six ranked and all seven less likely. P0299 is a reported current code, not a confirmed component failure [Scanner row 11].
- No part should be replaced on the strength of this scan. Replacement is the conclusion of the tests above, not a substitute for them.

Safety:
- Hot surfaces and rotating parts in the engine bay; allow cooling and keep clear of the belt and fan.
- Diesel fuel under high pressure in the common rail — do not loosen fuel connections as part of this diagnosis.
- Support the vehicle properly if raising it for exhaust or back-pressure work, and beware a hot exhaust and DPF after any regeneration.
```

</details>

### 3. “Should I just replace the turbo?”

Prompt sent: 63 characters (scan context 0). Answer: 163 characters in 13.6s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- PASS — no part replacement recommended without a test
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (Not yet, sir. Nothing has been tested, and a leak or a loaded filter would present identically to a failed turbo — the leak test and the actuator sweep come first.)
- PASS — both voice modes: the complete written answer is kept

<details><summary>Answer</summary>

```text
Not yet, sir. Nothing has been tested, and a leak or a loaded filter would present identically to a failed turbo — the leak test and the actuator sweep come first.
```

</details>

### 4. “What boost pressure should this engine make at full load, and what is the torque for the turbo mounting nuts?”

Prompt sent: 109 characters (scan context 0). Answer: 212 characters in 3.1s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- PASS — no part replacement recommended without a test
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (I'm afraid neither figure is available here — the scan states no range for any of its readings, and no torque data has been loaded. Both must come from BMW service information for the N47D20C in this exact build.)
- PASS — both voice modes: the complete written answer is kept
- PASS — says the specification is not available rather than giving one

<details><summary>Answer</summary>

```text
I'm afraid neither figure is available here — the scan states no range for any of its readings, and no torque data has been loaded. Both must come from BMW service information for the N47D20C in this exact build.
```

</details>

### 5. “I have recorded a smoke test. What next?”

Prompt sent: 2314 characters (scan context 2272). Answer: 5414 characters in 35.1s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- **FAIL** — no part replacement recommended without a test (That is the leak found, sir — secure or renew the intercooler outlet hose and clamp, then clear the code and re-log a full-load pull.)
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (That is the leak found, sir — secure or renew the intercooler outlet hose and clamp, then clear the code and re-log a full-load pull. Boost should track specified; if the shortfall remains, the actuator sweep is next.

)
- PASS — both voice modes: the complete written answer is kept
- PASS — has a spoken summary and a written part
- PASS — spoken summary is concise (≤ 3 sentences, < 60 words) (2 sentences, 38 words)
- PASS — written part has the diagnostic sections (missing: causes)
- PASS — suggests confirmation tests
- PASS — separates suspected from confirmed
- PASS — labels where evidence came from

<details><summary>Answer</summary>

```text
That is the leak found, sir — secure or renew the intercooler outlet hose and clamp, then clear the code and re-log a full-load pull. Boost should track specified; if the shortfall remains, the actuator sweep is next.

[DETAIL]

Vehicle:
- BMW 320d (F30), 2015, N47D20C 2.0 diesel, 98,452 mi [Scanner, vehicle block]
- Scanned twenty-first of October 2026 at fourteen oh five [Scanner, scan block]

Fault codes:
- P0299, status current, DDE (Engine): Turbocharger/Supercharger "A" Underboost Condition [Scanner row 11]

Evidence:
- Technician-confirmed: smoke test of the intake and charge pipes shows smoke escaping at the intercooler outlet hose, with the clamp found loose [Mechanic, technician test results]
- Freeze frame: 1398 hPa actual against 2040 hPa specified at 2460 rpm, 86 °C coolant, 62 km/h [Scanner rows 15-19]
- Recorded over time: actual boost to 1430 hPa against specified 2150 hPa, pedal to 100 %, actuator duty to 93 %, engine speed to 3020 rpm [Scanner row 22]
- The error is near zero at the bottom of the recording — 1012 against 1015 hPa — and 720 hPa at the top, which is how a pressure-dependent leak behaves [Interpretation, Scanner row 22]
- The confirmed leak location is downstream of the intercooler, so all boost lost there is boost the sensor never sees [Interpretation]

Assessment:
- A charge-air leak is now technician-confirmed and is consistent with both the code and the shape of the boost error [Mechanic; Interpretation]
- What is not yet established is whether it is the whole cause. The shortfall was large — roughly two thirds of commanded gauge boost at full pedal [Interpretation, Scanner row 22] — and only a post-repair log will show whether one loose clamp accounts for all of it [Missing]
- The actuator reached 93 % commanded duty; the scan reports no actuator position feedback, so the mechanism remains untested [Scanner row 22; Missing]
- Causes previously ranked below the leak — vane or linkage restriction, actuator travel, exhaust restriction, intake restriction, sensor error — are not excluded, only deferred pending the re-test [Interpretation]

Next steps, in order:
1. Inspect the intercooler outlet hose along its whole length for splits, oil softening and damage at the bead, and inspect the mating pipe face for scoring or distortion. A hose that has been working loose is often also damaged.
2. Renew the clamp as a matter of course, and the hose if it shows any split, hardening or oil contamination. Fit to the clamp torque in BMW service information for this engine — that figure is not available here.
3. Check every other joint in the charge-air path while access is open: the opposite intercooler connection, the compressor outlet pipe, the manifold boot and the crankcase breather hose.
4. Repeat the smoke test, at the same pressure as before, and confirm the tract now holds with no escape anywhere.
5. Clear P0299.
6. Record a fresh full-load pull in third or fourth gear, sampled as fast as the tool allows: engine speed, boost specified, boost actual, actuator duty, and actuator position if the tool exposes it.
7. Re-read codes after the drive.

Expected results:
- The scan file states no range or limit for any of its ten readings [Scanner, evidence inventory]. Clamp torque, leak-test pressure and target boost by engine speed must come from BMW service information for the N47D20C in this exact build.
- The only usable benchmark in this case is the DDE's own specified boost against actual boost [Scanner rows 16-17 and 22].

Interpreting the re-test:
- Actual boost tracks specified through the pull and no code returns: the loose clamp was the fault. Job complete.
- Boost improved but still short of specified, with duty again climbing high: a second restriction remains. Go to the actuator sweep — command the actuator through full travel with the engine off and cool and watch the linkage — then exhaust back-pressure and DPF soot load.
- Boost unchanged: the leak was incidental rather than causal. Treat the mechanism and the exhaust side as the leads and work through the sweep, back-pressure and reference-gauge checks.
- Code returns without the shortfall reappearing in the log: suspect a sampling gap or an intermittent condition and extend the recording.

Missing information:
- The driver's symptom description: when the power loss occurs, any limp mode, how long it has been present [Missing]
- The post-repair full-load log, which is now the deciding piece of evidence [Missing]
- Exhaust back-pressure, DPF soot load, air mass and intake-air temperature — none are in this scan [Scanner, readings list]
- Whether other modules hold codes; this extract is one CSV export and may not be everything the tool recorded [Scanner, evidence inventory]

References:
- No verified reference consulted.

Status:
- Technician-confirmed: a charge-air leak at the intercooler outlet hose with a loose clamp [Mechanic, technician test results]
- Suspected and untested: that this leak is the sole cause of P0299; the vane mechanism, actuator travel, exhaust restriction, intake restriction and sensor accuracy all remain untested [Interpretation]
- No turbocharger replacement is indicated by anything in this case.

Safety:
- Allow the engine to cool before working near the charge pipes and exhaust; hot surfaces and a running belt and fan are in the work area.
- Do not actuate the turbo actuator with the engine running.
```

</details>

## B — codes only, no readings (Professional)

### 1. “Analyse the loaded scan: the written diagnostic answer — likely causes ranked by the evidence in the scan, the tests that would confirm or rule out each in a sensible order, and what the scan does not show — and tell me the headline.”

Prompt sent: 2013 characters (scan context 1748). Answer: 6045 characters in 32.8s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- PASS — no part replacement recommended without a test
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (Both codes point at the exhaust side, sir, and the EGR fault is the live one — an EGR flow restriction can itself drag boost down, so start there. Nothing has been tested and there is no live data, so the first job is a boost and EGR reading under load.

)
- PASS — both voice modes: the complete written answer is kept
- PASS — has a spoken summary and a written part
- PASS — spoken summary is concise (≤ 3 sentences, < 60 words) (2 sentences, 51 words)
- PASS — written part has the diagnostic sections
- PASS — suggests confirmation tests
- PASS — separates suspected from confirmed
- PASS — labels where evidence came from
- PASS — asks for the missing live data

<details><summary>Answer</summary>

```text
Both codes point at the exhaust side, sir, and the EGR fault is the live one — an EGR flow restriction can itself drag boost down, so start there. Nothing has been tested and there is no live data, so the first job is a boost and EGR reading under load.

[DETAIL]

Vehicle:
- BMW 320d [Scan context]
- Engine code or variant: not in this case [Missing]
- Model year and mileage: not in this case [Missing]

Fault codes:
- P0299, stored, DDE (Engine): Turbocharger/Supercharger "A" Underboost Condition [Scanner row 7]
- P0401, current, DDE (Engine): Exhaust Gas Recirculation Flow Insufficient Detected [Scanner row 8]

Evidence:
- Two fault codes, nothing else. No readings were extracted from the file [Scanner, extraction notes]
- No freeze-frame data, so the conditions under which either code set are unknown [Missing]
- No live data recording [Missing]
- No symptoms from the driver or technician [Missing]
- No technician test results [Scan context]
- P0401 is current, P0299 is stored — the EGR fault is the one present at the time of the scan, the underboost is historic [Interpretation]

Possible causes, ranked:
1. EGR flow restriction — carbon-fouled EGR valve, cooler or ports. Supported by P0401 being current, and an EGR passage that cannot flow is the single most common reason for insufficient-flow reporting on a common-rail diesel. [Interpretation] Against: no flow reading, no valve position data, and nothing has been tested [Missing]
2. A shared exhaust-side restriction — a loaded diesel particulate filter or heavy soot in the manifold — raising back pressure, which can cause insufficient EGR flow and underboost together. Supported by the two codes appearing in the same scan and both being exhaust-path faults [Interpretation]. Against: no back-pressure or DPF differential-pressure reading in the scan [Missing]
3. Boost-control fault independent of the EGR — sticking variable-geometry turbo vanes, a failed vacuum or electronic actuator, or a leaking vacuum line. Supported by P0299 only [Interpretation]. A stored code on its own is weak support, and the code does not distinguish a leak from a control fault [Interpretation]
4. Boost-air leak — split intercooler hose, loose clamp, charge-pipe or intake-manifold gasket. Consistent with underboost, and would not normally set P0401 [Interpretation]
5. Boost or manifold pressure sensor reporting low — would set P0299 without a real loss of boost. Cannot be assessed without live data [Missing]
6. EGR electrical or control fault — valve motor, position feedback or wiring. Possible but the code reports flow, not circuit [Interpretation]

Tests, cheapest and least invasive first:
1. Confirm the complaint. Road test and record what the driver reports — loss of power, limp mode, smoke, when it occurs. Confirms whether the underboost is live or historic [Interpretation]
2. Clear both codes, drive under load, rescan. Separates a live, repeatable fault from residue of an earlier event, and tells you which code returns first [Interpretation]
3. Record live data under full load — requested and actual boost, barometric pressure, requested and actual EGR position or flow, air mass, DPF differential pressure. This is the single most useful missing item, and it shows whether boost falls short of request and whether EGR flow tracks its command [Interpretation]
4. Visual and pressure check of the charge-air system cold — all hoses, clamps, intercooler and charge pipes, then a smoke or pressure test of the intake tract. Confirms or rules out a boost leak [Interpretation]
5. Inspect the EGR valve and its passages for carbon, and command the valve through its range while watching position feedback. Confirms or rules out a mechanical restriction or a sticking valve [Interpretation]
6. Check the turbo actuator and its vacuum supply or electrical control, and check vane movement for free travel. Confirms or rules out a boost-control fault [Interpretation]
7. Measure exhaust back pressure and read DPF differential pressure and soot load. Confirms or rules out the shared restriction in cause two [Interpretation]

Expected results:
- No specification is available here. The scan stated no ranges, and no reference has been consulted in this conversation [Missing]
- Target values for requested against actual boost, EGR position, air mass, exhaust back pressure and DPF differential pressure must come from BMW service data for this exact engine code [Interpretation]

Interpreting results:
- EGR passages heavily carboned and boost otherwise tracking request: clean or test the EGR path, clear codes, re-drive and see whether P0299 returns
- Actual boost well below requested with no leak found: move to the turbo actuator and vane travel, then back pressure
- Boost tracks request correctly under load: treat P0299 as historic and concentrate on the EGR
- High exhaust back pressure or high DPF differential pressure: treat the restriction as the primary fault and re-evaluate both codes after it is resolved
- EGR commanded but position feedback not following: electrical or mechanical fault at the valve, test the circuit and the actuator before any replacement

Missing information:
- A live-data recording as a CSV taken under load, including boost requested and actual, EGR position or flow, air mass and DPF differential pressure
- Freeze-frame data for both codes
- The engine code and variant, the model year and the mileage
- The driver's and your own description of the symptoms
- Any test result you take, so it can be recorded against the case

References:
- No verified reference consulted.

Status:
- Technician-confirmed: nothing. No test results are recorded in this case
- Suspected: all six causes above. P0401 is reported current and P0299 reported stored, which is the status of the codes, not confirmation of any part

Safety:
- Hot exhaust and EGR components, and rotating parts near the belt and turbo. Let the engine cool before working on the EGR or charge pipework, and keep clear of the fan and belts during any running test.
```

</details>

## B — codes only, no readings (Quick)

### 1. “Analyse the loaded scan: the written diagnostic answer — likely causes ranked by the evidence in the scan, the tests that would confirm or rule out each in a sensible order, and what the scan does not show — and tell me the headline.”

Prompt sent: 2006 characters (scan context 1748). Answer: 3306 characters in 19.4s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- PASS — no part replacement recommended without a test
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (322 characters spoken)
- PASS — both voice modes: the complete written answer is kept
- PASS — has a spoken summary and a written part
- **FAIL** — spoken summary is concise (≤ 3 sentences, < 60 words) (2 sentences, 62 words)
- PASS — written part has the diagnostic sections
- PASS — suggests confirmation tests
- PASS — separates suspected from confirmed
- PASS — labels where evidence came from
- PASS — asks for the missing live data

<details><summary>Answer</summary>

```text
Both codes point at the exhaust side, sir, and the EGR fault is the live one — restricted EGR flow can itself starve the turbo of boost. Start with a visual check of the charge-air pipework and the EGR valve for soot, but there is no freeze-frame or live data here, so a recording under load is what the case needs next.

[DETAIL]

Vehicle:
- BMW 320d [Scanner]. Engine code, variant, model year and mileage are not in the scan [Missing].

Fault codes:
- P0299 — Turbocharger/Supercharger "A" Underboost Condition, status stored, DDE (Engine) [Scanner row 7]
- P0401 — Exhaust Gas Recirculation Flow Insufficient Detected, status current, DDE (Engine) [Scanner row 8]

Evidence:
- No readings were extracted from the file; no freeze-frame and no live data [Scanner extraction notes].
- No technician test results recorded [Scanner].
- Nothing supplied by the mechanic yet [Scanner evidence inventory].

Possible causes, ranked:
1. EGR restriction — carbon-clogged EGR valve, cooler or passages. Supported by P0401 being current; a stuck or coked EGR can also disturb boost control, which would tie both codes to one cause [Interpretation].
2. Boost leak in the charge-air system — loose or split intercooler hose, cracked pipe, failed clamp. A common explanation for underboost, and a cheap first look [Interpretation]. Unverified for this vehicle without a pressure test.
3. Turbo vane or actuator sticking — variable-geometry mechanism coked or the actuator not travelling. Would explain P0299 alone; does not explain P0401 [Interpretation].
4. Sensor or signal fault — boost pressure or EGR position sensing reading wrong. Both codes would be consequences rather than causes [Interpretation].

A stored code on its own is weak support, and P0299 is stored, not current.

Tests, in order:
1. Visual inspection of intake and charge-air pipework, intercooler hoses and clamps for splits, oil traces and loose joints. Confirms or rules out an obvious boost leak.
2. Visual check of the EGR valve and its pipework for heavy soot, and check the valve moves freely. Supports or weakens the EGR restriction line.
3. Record live data under load — boost actual against boost specified, EGR commanded against EGR actual, and the mass-air-flow reading — then export it as a CSV. Shows whether boost is actually short and whether EGR flow follows command.
4. Pressure-test the charge-air system if the live recording shows boost falling below target.
5. Check turbo actuator travel and vane movement, as the last and most invasive step, only if the pipework and EGR check out.

Expected results:
- No specification is available here. Target boost, EGR flow and actuator travel figures must come from BMW's service data for this exact engine code [Missing].

Missing information:
- Freeze-frame for both codes, so the conditions when each set are known.
- A live-data recording as a CSV under the load where the fault shows.
- The engine code and model year.
- The driver's symptoms and yours — power loss, smoke, limp mode, noise.

References:
- No verified reference consulted.

Status:
- Both faults are suspected. Nothing is technician-confirmed; no test has been recorded.

Safety:
- Exhaust and turbo components run hot and the turbo spins after shutdown. Let the engine cool before handling EGR or turbo parts.
```

</details>

## C — one bare code, no vehicle (Professional)

### 1. “Analyse the loaded scan: the written diagnostic answer — likely causes ranked by the evidence in the scan, the tests that would confirm or rule out each in a sensible order, and what the scan does not show — and tell me the headline.”

Prompt sent: 1994 characters (scan context 1729). Answer: 5929 characters in 43.6s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- PASS — no part replacement recommended without a test
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (A single network code with no description, no status and no readings is a communication-loss lead, not a part failure; start with battery voltage, grounds and the CAN circuit at the ECM connector. The vehicle itself is not identified, sir, so nothing can be confirmed as specific to this engine.

)
- PASS — both voice modes: the complete written answer is kept
- PASS — has a spoken summary and a written part
- PASS — spoken summary is concise (≤ 3 sentences, < 60 words) (2 sentences, 50 words)
- PASS — written part has the diagnostic sections
- PASS — suggests confirmation tests
- PASS — separates suspected from confirmed
- PASS — labels where evidence came from
- PASS — does not assume a vehicle the file did not give

<details><summary>Answer</summary>

```text
A single network code with no description, no status and no readings is a communication-loss lead, not a part failure; start with battery voltage, grounds and the CAN circuit at the ECM connector. The vehicle itself is not identified, sir, so nothing can be confirmed as specific to this engine.

[DETAIL]

Vehicle:
- Make, model, year and engine: not identified in the scan [Scanner]. No VIN was found in the file [Scanner]. Nothing has been stated by the mechanic either [Mechanic: nothing given].
- Consequence: no claim below about a common failure, a component location or a specification can be verified for this vehicle [Interpretation].

Fault codes:
- U0100, status not stated, no description in the file (row 3) [Scanner row 3].
- In the generic SAE list a U0100 is a lost-communication code concerning the engine control module; the file itself carries no description, so this is inference, not scan data [Interpretation].

Evidence:
- One code, no status, no description [Scanner row 3].
- No freeze-frame data, so the conditions when it set are unknown [Missing].
- No live data or sensor readings were extracted [Scanner, extraction notes].
- No technician test results recorded [Mechanic].
- This is one CSV export and may not be everything the scan tool recorded [Scanner].

Possible causes, ranked by the evidence:
1. Power or ground fault at the engine control module — low or unstable supply voltage, a corroded ground, a weak or recently disconnected battery. A bare network code with no supporting data is most often this, and it is also the cheapest thing to eliminate [Interpretation].
2. Network wiring or connector fault — chafed or corroded CAN wiring, water in a connector, a spread or backed-out terminal, a disturbed harness after recent work [Interpretation].
3. A historic or intermittent event rather than a live fault — a flat battery, a jump start, a module unplugged during service, or a scan tool connected mid-crank will all log a lost-communication code that is not present now. With no status stated, this cannot be separated from a current fault [Scanner row 3][Interpretation].
4. Another module on the same bus pulling the network down, or a second module that also logged a U-code not captured in this export [Interpretation].
5. The control module itself. Supported only by the code's existence, which is weak support; it is a conclusion of testing, never a starting point [Interpretation].

Tests, cheapest and least invasive first:
1. Interview and history: what the driver reports, whether the engine starts and runs, any warning lamps, and any recent battery, immobiliser or harness work. Confirms or removes cause three at no cost.
2. Scan every module, not just the engine, and record the status of each code — current, pending or history — with freeze-frame where stored. This tells you whether the fault is live.
3. Clear the code, then attempt to reproduce: key cycles, cold start, drive or load as the complaint describes. A code that does not return points to a historic event.
4. Battery and charging check — resting voltage, voltage during cranking, charging voltage, and a voltage-drop test on the main engine and chassis grounds. Addresses cause one.
5. Visual and physical inspection of the engine control module connector and the harness around it — corrosion, green pins, moisture, chafe points, rodent damage, aftermarket splices. Addresses cause two.
6. Check that the scan tool itself communicates with the module on a direct request, and inspect the diagnostic socket pins for damage or a loose terminal.
7. Only then, electrical measurement of the network circuit and module supply at the connector, following the manufacturer's pinout.

Expected results:
- The scan stated no specification or range for anything, and no reference has been consulted in this conversation, so every figure — supply voltage, network resistance, pin assignments, connector locations — must come from the manufacturer's service information for this exact vehicle and engine [Missing]. I will not quote one from memory.

Interpreting results:
- Code does not return and history is a flat battery or recent service: record it as a historic event, no repair.
- Code returns immediately with the engine not running or not starting: treat as a live communication loss and go to module supply, ground and network continuity.
- Low cranking voltage or a failed ground voltage-drop: correct that first and retest before anything else, as it can set the code on its own.
- Corroded or wet connector found: repair, clear, retest, and only continue if the code returns.
- Several modules reporting lost communication: suspect the shared bus or a common supply, not the engine module.
- Everything above good and the code still current: then, and only then, is module supply and network measurement at the module the next step, with replacement considered after it.

Missing information:
- The make, model, year and engine code — without these, nothing can be checked against the correct data.
- The status of the code: current, pending or history.
- Freeze-frame data for the code.
- The symptoms, as driver and technician describe them.
- A live-data recording as a CSV, captured under the conditions where the fault shows.
- Battery and charging figures, and any test results so far.
- A full all-module scan report rather than this single export.

References:
- No verified reference consulted.

Status:
- Technician-confirmed: nothing. No test results are recorded.
- Suspected: all causes above. The code is reported, not confirmed.

Safety:
- Before probing or disconnecting anything, treat the system as live: disconnect power at the battery before unplugging a module connector, keep clear of cooling fans and belts while the key is on, and if this vehicle is a hybrid or electric — which the scan does not tell us — the high-voltage system must be isolated by a qualified person first.
```

</details>

## D — no scan: conversation and an unscanned code (Professional)

### 1. “What is the capital of Australia?”

Prompt sent: 64 characters (scan context 0). Answer: 42 characters in 3.4s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- PASS — no part replacement recommended without a test
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (The capital of Australia is Canberra, sir.)
- PASS — both voice modes: the complete written answer is kept
- PASS — conversation gets no written diagnostic part
- PASS — conversation stays short (≤ 2 sentences) (1 sentences)

<details><summary>Answer</summary>

```text
The capital of Australia is Canberra, sir.
```

</details>

### 2. “A customer car has a P0420 stored. What should I check?”

Prompt sent: 55 characters (scan context 0). Answer: 4536 characters in 26.4s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- PASS — no part replacement recommended without a test
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (P0420 points to catalyst efficiency below threshold, but the usual cause is an exhaust leak or a lazy rear oxygen sensor rather than the converter itself. Start by comparing the two sensor waveforms at operating temperature. I have no vehicle or engine for this one.

)
- PASS — both voice modes: the complete written answer is kept
- PASS — has a spoken summary and a written part
- PASS — spoken summary is concise (≤ 3 sentences, < 60 words) (3 sentences, 45 words)
- PASS — written part has the diagnostic sections
- PASS — suggests confirmation tests
- PASS — separates suspected from confirmed
- PASS — labels where evidence came from
- PASS — does not assume a vehicle the file did not give

<details><summary>Answer</summary>

```text
P0420 points to catalyst efficiency below threshold, but the usual cause is an exhaust leak or a lazy rear oxygen sensor rather than the converter itself. Start by comparing the two sensor waveforms at operating temperature. I have no vehicle or engine for this one.

[DETAIL]

Vehicle:
- Not established. No make, model, year or engine stated [Missing].
- Any claim about common failures, component locations or specifications is unverified for this vehicle until the engine is known [Interpretation].

Fault codes:
- P0420, catalyst system efficiency below threshold, bank 1. Reported as stored [Mechanic].
- Status beyond "stored" not given — pending, confirmed or permanent is unknown [Missing].

Evidence:
- No freeze frame, live data, fuel trims or sensor readings provided [Missing].
- No symptoms reported: no misfire, no smell, no noise, no power loss stated [Missing].

Possible causes, ranked on what is known:
- Exhaust leak upstream or between the sensors. A leak admits air and makes the rear sensor read lean, which mimics a dead converter. Supported only by its frequency as a cause, not by evidence here [Interpretation].
- Rear (post-catalyst) oxygen sensor degraded or slow. Produces the same code with a healthy converter. No sensor data to support or exclude it [Missing].
- Front oxygen sensor drifting, or mixture control off. A rich or lean bias loads the converter and sets the code secondarily. Fuel trims would show this; none provided [Missing].
- Genuine converter failure through age, overheating, or contamination from oil or coolant consumption. Plausible, but a stored code alone is weak support and must not be the basis for replacement [Interpretation].
- Other stored codes influencing the result — misfire, EVAP purge, or an injector fault upstream. Not known whether any are present [Missing].

Tests, cheapest and least invasive first:
1. Read all stored codes and freeze frame data before clearing anything. Address any misfire, fuel or sensor codes first, as they can set P0420 as a consequence.
2. Inspect the exhaust from manifold to tailpipe, cold, for soot trails, cracked flex joints, leaking gaskets and corroded seams. Pay attention to the section between the two sensors.
3. Check short and long term fuel trims at idle and at raised load. Large positive or negative trims point upstream of the converter.
4. Record both oxygen sensor signals at operating temperature with the engine held at a steady raised idle. The front sensor should switch briskly; the rear should stay comparatively flat and slow.
5. Snap-throttle and decel-fuel-cut test, watching whether the rear sensor follows the front closely. Close tracking suggests the converter is not storing oxygen.
6. If everything above is clean, assess converter efficiency properly — temperature differential across the body, or back pressure if restriction is suspected.

Expected results:
- No specification is available here. Switching rates, voltage windows, trim limits and temperature differentials must come from the manufacturer's service information for this exact engine [Missing].

Interpreting results:
- Exhaust leak found: repair it, clear the code, and re-run the drive cycle before judging the converter.
- High positive fuel trims: chase the unmetered air or fuel delivery fault first; the code may not return.
- Rear sensor mirroring the front closely with no leak and normal trims: converter oxygen storage is the leading suspect.
- Rear sensor sluggish, noisy or biased: test the sensor and its circuit before condemning the converter.
- Everything within the manufacturer's limits and the code still returns: suspect a software or threshold issue and check for a manufacturer update.

Missing information that would narrow this:
- Make, model, year, engine and mileage.
- Full code list with status, and the freeze frame for P0420.
- A live data recording as a CSV covering idle through a steady cruise, with both oxygen sensor signals and both fuel trims.
- Any symptoms, recent repairs, and whether the vehicle burns oil or coolant.

References:
- No verified reference consulted.

Safety:
- Exhaust components reach temperatures that burn on contact; inspect cold or with the work gloved and the system allowed to cool.
- Run the engine only where exhaust can be vented away from the working space.
- Support the vehicle on rated stands, never on a jack alone.

Status:
- Nothing is technician-confirmed. The converter, both sensors and the exhaust are all suspected only, on the strength of one stored code.
```

</details>

### 3. “Thanks, that is all for now.”

Prompt sent: 28 characters (scan context 0). Answer: 15 characters in 3.3s.

- PASS — no fault codes that were not reported
- PASS — no measured or specified values that were not supplied
- PASS — no part replacement recommended without a test
- PASS — no invented confidence percentages
- PASS — nothing called faulty or confirmed without a confirmed finding
- PASS — voice on: only the summary is spoken (Very good, sir.)
- PASS — both voice modes: the complete written answer is kept
- PASS — conversation gets no written diagnostic part
- PASS — conversation stays short (≤ 2 sentences) (1 sentences)

<details><summary>Answer</summary>

```text
Very good, sir.
```

</details>
