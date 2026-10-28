/**
 * The shape of a garage workbook: which sheets, which columns, what each holds.
 *
 * One definition drives everything — the template a new workbook is created
 * from, how an existing workbook's headers are matched, how a cell is read
 * back into a record and written out of one. Column ORDER is only used for
 * new workbooks: an imported workbook keeps its own order and any extra
 * columns, and headers are matched by name.
 *
 * Every record carries what a future CRM sync needs to avoid duplicates and
 * conflicting edits, without anything being synced yet:
 *   - ID        our stable key, never reused or changed (CUS-…, VEH-…, PUR-…);
 *   - CRM ID    empty until a record is linked to a CRM record;
 *   - Version   a revision counter, bumped on every change, for optimistic
 *               concurrency (a sync only applies an edit made against the
 *               version it last saw);
 *   - Updated   when it last changed, in UTC.
 * See docs/garage-records.md, "Connecting a CRM".
 */

/** @typedef {'id'|'ref'|'text'|'name'|'phone'|'email'|'postcode'|'reg'|'vin'|'int'|'year'|'money'|'date'|'timestamp'|'status'} Kind */

/**
 * @typedef {object} Column
 * @property {string} key       field name in a record
 * @property {string} header    header text in the sheet
 * @property {Kind} kind
 * @property {number} width     column width for new workbooks
 * @property {string[]} [aliases] other header spellings accepted on import
 * @property {boolean} [contact] personal contact detail: masked in the activity log, never logged
 * @property {boolean} [system] maintained by JARVIS, not editable by command
 */

const audit = /** @type {Column[]} */ ([
  { key: 'status', header: 'Status', kind: 'status', width: 10, system: true },
  { key: 'crmId', header: 'CRM ID', kind: 'text', width: 14, system: true, aliases: ['crm id', 'crmid', 'external id'] },
  { key: 'createdAt', header: 'Created', kind: 'timestamp', width: 21, system: true, aliases: ['created at', 'created'] },
  { key: 'updatedAt', header: 'Updated', kind: 'timestamp', width: 21, system: true, aliases: ['updated at', 'updated', 'last updated'] },
  { key: 'version', header: 'Version', kind: 'int', width: 9, system: true, aliases: ['rev', 'revision'] },
])

export const SHEETS = {
  customer: {
    sheet: 'Customers',
    prefix: 'CUS',
    columns: /** @type {Column[]} */ ([
      { key: 'id', header: 'Customer ID', kind: 'id', width: 16, aliases: ['customerid', 'customer id', 'id'] },
      { key: 'name', header: 'Name', kind: 'name', width: 26, aliases: ['customer name', 'full name', 'customer'] },
      { key: 'phone', header: 'Phone', kind: 'phone', width: 18, contact: true, aliases: ['telephone', 'phone number', 'mobile', 'tel'] },
      { key: 'email', header: 'Email', kind: 'email', width: 28, contact: true, aliases: ['email address', 'e-mail'] },
      { key: 'address', header: 'Address', kind: 'text', width: 34, contact: true, aliases: ['address line 1', 'street'] },
      { key: 'postcode', header: 'Postcode', kind: 'postcode', width: 11, contact: true, aliases: ['post code', 'zip', 'postal code'] },
      { key: 'notes', header: 'Notes', kind: 'text', width: 34 },
      ...audit,
    ]),
  },
  vehicle: {
    sheet: 'Vehicles',
    prefix: 'VEH',
    columns: /** @type {Column[]} */ ([
      { key: 'id', header: 'Vehicle ID', kind: 'id', width: 16, aliases: ['vehicleid', 'vehicle id', 'id'] },
      { key: 'customerId', header: 'Customer ID', kind: 'ref', width: 16, aliases: ['customerid', 'owner id', 'customer id'] },
      { key: 'registration', header: 'Registration', kind: 'reg', width: 13, aliases: ['reg', 'registration number', 'vrm', 'plate'] },
      { key: 'make', header: 'Make', kind: 'text', width: 14, aliases: ['manufacturer'] },
      { key: 'model', header: 'Model', kind: 'text', width: 16 },
      { key: 'year', header: 'Year', kind: 'year', width: 8, aliases: ['model year'] },
      { key: 'vin', header: 'VIN', kind: 'vin', width: 20, aliases: ['chassis number', 'vin number'] },
      { key: 'mileage', header: 'Mileage', kind: 'int', width: 11, aliases: ['odometer', 'miles'] },
      { key: 'mileageDate', header: 'Mileage Recorded', kind: 'date', width: 15, system: true, aliases: ['mileage date'] },
      { key: 'notes', header: 'Notes', kind: 'text', width: 30 },
      ...audit,
    ]),
  },
  purchase: {
    sheet: 'Purchases',
    prefix: 'PUR',
    columns: /** @type {Column[]} */ ([
      { key: 'id', header: 'Purchase ID', kind: 'id', width: 16, aliases: ['purchaseid', 'purchase id', 'id'] },
      { key: 'customerId', header: 'Customer ID', kind: 'ref', width: 16, aliases: ['customerid', 'customer id'] },
      { key: 'vehicleId', header: 'Vehicle ID', kind: 'ref', width: 16, aliases: ['vehicleid', 'vehicle id'] },
      { key: 'purchaseDate', header: 'Date', kind: 'date', width: 12, aliases: ['purchase date', 'invoice date', 'receipt date'] },
      { key: 'merchant', header: 'Merchant', kind: 'text', width: 22, aliases: ['supplier', 'vendor', 'shop'] },
      { key: 'receiptNumber', header: 'Receipt No', kind: 'text', width: 14, aliases: ['receipt number', 'invoice number', 'invoice no', 'receipt no.'] },
      { key: 'items', header: 'Items', kind: 'text', width: 44, aliases: ['description', 'items purchased'] },
      { key: 'subtotal', header: 'Subtotal', kind: 'money', width: 11, aliases: ['net', 'net amount'] },
      { key: 'vat', header: 'VAT', kind: 'money', width: 10, aliases: ['tax', 'vat amount'] },
      { key: 'total', header: 'Total', kind: 'money', width: 11, aliases: ['amount', 'gross', 'total amount'] },
      { key: 'receiptRef', header: 'Receipt File', kind: 'text', width: 30, system: true, aliases: ['receipt file', 'receipt ref'] },
      { key: 'source', header: 'Source', kind: 'text', width: 10, system: true },
      { key: 'notes', header: 'Notes', kind: 'text', width: 28 },
      ...audit,
    ]),
  },
  activity: {
    sheet: 'Activity Log',
    prefix: 'ACT',
    columns: /** @type {Column[]} */ ([
      { key: 'id', header: 'Log ID', kind: 'id', width: 16, aliases: ['logid', 'log id', 'id'] },
      { key: 'at', header: 'Timestamp', kind: 'timestamp', width: 21, aliases: ['time', 'date'] },
      { key: 'opId', header: 'Operation ID', kind: 'text', width: 16, aliases: ['operation id', 'op id'] },
      { key: 'operation', header: 'Operation', kind: 'text', width: 18 },
      { key: 'recordType', header: 'Record Type', kind: 'text', width: 12, aliases: ['type'] },
      { key: 'recordId', header: 'Record ID', kind: 'text', width: 16 },
      { key: 'summary', header: 'Summary', kind: 'text', width: 40 },
      { key: 'changes', header: 'Changes', kind: 'text', width: 50 },
      { key: 'source', header: 'Source', kind: 'text', width: 10 },
    ]),
  },
}

/** @typedef {keyof typeof SHEETS} RecordType */
export const RECORD_TYPES = /** @type {RecordType[]} */ (Object.keys(SHEETS))

export const STATUSES = ['Active', 'Voided']

/** Normalised header text, for matching an existing sheet's columns. */
export const headerKey = (s) => String(s ?? '').trim().toLowerCase().replace(/[_\s]+/g, ' ').replace(/[.:]$/, '')

/** Columns the sheet cannot work without. The rest are created when missing. */
export const REQUIRED = {
  customer: ['id', 'name'],
  vehicle: ['id', 'registration'],
  purchase: ['id', 'total'],
  activity: ['id', 'at', 'operation'],
}

export function columnFor(type, key) {
  return SHEETS[type].columns.find((c) => c.key === key)
}

/** A short, contact-free label for a record, safe for the activity log. */
export function recordLabel(type, r) {
  if (!r) return ''
  if (type === 'customer') return r.name || r.id
  if (type === 'vehicle') return [r.registration, [r.year, r.make, r.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || r.id
  if (type === 'purchase') return [r.purchaseDate, r.merchant, r.receiptNumber ? `#${r.receiptNumber}` : ''].filter(Boolean).join(' · ') || r.id
  return r.id
}
