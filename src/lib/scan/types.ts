/**
 * The shape of an imported diagnostic scan, and of the case built around it.
 *
 * Everything in a ScanReport was read out of a file. Nothing is inferred,
 * looked up or filled in: a field the file did not state is absent, and every
 * code and reading carries a pointer back to where in the file it came from,
 * so a mechanic can check any line against the original printout.
 */

/** Where in the original file a value was read. */
export type SourceRef = {
  file: string
  /** PDF page, 1-based. Absent for CSV. */
  page?: number
  /** PDF line on that page, or CSV row, 1-based. */
  line: number
  /** The text as it appeared, trimmed — the evidence for the parsed value. */
  raw: string
}

/** One row of the file, already split into cells. PDF lines and CSV rows both
 *  arrive as this, so one parser reads both. */
export type Row = {
  page?: number
  line: number
  cells: string[]
}

export type DtcStatus =
  | 'current'
  | 'pending'
  | 'stored'
  | 'history'
  | 'permanent'
  | 'intermittent'
  | 'unknown'

export type Dtc = {
  /** As printed, upper-cased: P0299, U0100-00. */
  code: string
  description: string
  status: DtcStatus
  /** The status words exactly as the file gave them, if any. */
  statusText: string
  /** The module or system the code was listed under, if the file said. */
  module: string
  source: SourceRef
}

export type Measurement = {
  name: string
  /** The value exactly as printed. */
  value: string
  /** Parsed number, when the value is one. */
  numeric: number | null
  /** The unit exactly as printed; empty when the file gave none. */
  unit: string
  /** The reference range the FILE stated, if any. Never one of ours. */
  range: { min: number; max: number; raw: string } | null
  /** Only set when the file stated a range: whether the value sits outside it. */
  outOfRange: boolean | null
  /** For time-series CSV: how many samples, and their spread. */
  samples?: { count: number; min: number; max: number }
  /** 'freeze' when the file listed it under a freeze-frame heading — a snapshot
   *  taken when a code set, not a reading of the engine as it is now. */
  frame?: 'freeze'
  module: string
  source: SourceRef
}

/** What a pressure reading is measured against, as the file said it. A
 *  reading's reference is never guessed from its values: 'unstated' means the
 *  heading did not say. */
export type PressureRef = 'absolute' | 'gauge' | 'unstated'

/** What a channel measures, read from its unit first and its name second. */
export type Quantity =
  | 'pressure'
  | 'temperature'
  | 'speed'
  | 'rotation'
  | 'percent'
  | 'flow'
  | 'voltage'
  | 'current'
  | 'lambda'
  | 'count'
  | 'angle'
  | 'time'
  | 'other'

/** One column of a live-data recording, every sample kept. */
export type Channel = {
  /** Unique within the recording. */
  id: string
  /** The column heading exactly as printed. */
  header: string
  name: string
  /** The unit, in one spelling per unit ("km/h" for kmh, kph, km_h); '' when the file gave none. */
  unit: string
  quantity: Quantity
  /** Pressure channels only: absolute or gauge, and the words that said so. */
  pressure?: { ref: PressureRef; said: string }
  /** One per sample; null where the cell was empty or not a number. */
  values: (number | null)[]
  /** Cells that held text that is not a number ("---", "N/A"). Also null in values. */
  invalid: number
  /**
   * The reading as printed, by sample index, wherever it was printed in
   * another unit than `unit`: converted into values, or left out (null) when
   * it could not safely be. Absent when every reading was in `unit`.
   */
  original?: Record<number, string>
}

/** A live-data recording: a time column and the channels sampled against it. */
export type Recording = {
  id: string
  file: string
  /** CSV row of the column headings. */
  headerLine: number
  time: {
    header: string
    /** 's' when the times are in known units (converted to seconds);
     *  '' when the file gave bare numbers with no unit, kept as printed. */
    unit: 's' | ''
    /** How the file wrote time: elapsed numbers, or clock / date-time stamps. */
    format: 'elapsed' | 'clock'
    /** The first timestamp as printed. */
    first: string
  }
  /** Time of each sample, from the first one. */
  t: number[]
  /** CSV row of each sample. */
  lines: number[]
  channels: Channel[]
  /** What was wrong with the rows: unreadable times, short rows, gaps. */
  issues: string[]
  /** Set when the recording was longer than is kept. */
  truncated?: { kept: number; total: number }
}

/** Vehicle facts as stated in the file. Safe-to-share subset is decided in privacy.ts. */
export type VehicleInfo = {
  vin?: string
  make?: string
  model?: string
  year?: string
  engine?: string
  mileage?: string
  software?: string
  testDate?: string
}

/** Personal details some reports carry. Kept on this machine only. */
export type CustomerInfo = {
  name?: string
  phone?: string
  email?: string
  address?: string
  registration?: string
}

export type ScanReport = {
  fileName: string
  kind: 'pdf' | 'csv'
  importedAt: number
  /** True when the file says it is sample data, or was loaded as a sample. */
  sample: boolean
  vehicle: VehicleInfo
  /** Which vehicle fields were typed by the technician rather than read. */
  manual: (keyof VehicleInfo)[]
  customer: CustomerInfo
  /** Every labelled personal value in the file, repeats and aliases included
   *  ("Customer" and "Owner" both). Redacted from anything sent to an AI.
   *  Optional: cases saved before it existed have only `customer`. */
  redact?: string[]
  dtcs: Dtc[]
  measurements: Measurement[]
  /** Live-data recordings with every sample, for graphs and analysis.
   *  Optional: cases saved before it existed have only the summaries in measurements. */
  recordings?: Recording[]
  /** Systems the report said had no faults ("ABS — No fault"). */
  clearSystems: { module: string; source: SourceRef }[]
  /** What could not be read, or looked wrong. Shown to the user, sent to the AI. */
  warnings: string[]
  /** Rows read in total, for the "extracted N of M" readout. */
  rowCount: number
}

export type FindingStatus = 'suspected' | 'confirmed' | 'ruled-out'

/** A conclusion the technician has reviewed. Only they set the status. */
export type Finding = {
  id: string
  title: string
  status: FindingStatus
  /** What supports it — a test result, a measurement. Required to confirm. */
  evidence: string
  /** Codes it relates to. */
  codes: string[]
  at: number
}

export type TestResult = {
  id: string
  test: string
  result: string
  at: number
}

export type ThreadEntry = {
  at: number
  role: 'user' | 'jarvis'
  text: string
  conversationId: string
}

export type ScanCase = {
  id: string
  createdAt: number
  updatedAt: number
  /** Groups cases into a vehicle history. VIN when known. */
  vehicleKey: string
  /** Every conversation this case was discussed in. */
  conversationIds: string[]
  report: ScanReport
  notes: string
  tests: TestResult[]
  findings: Finding[]
  /** The questions and answers asked about this scan. */
  thread: ThreadEntry[]
  /** The customer report, once the technician has edited it. null = generated. */
  customerReport: string | null
}
