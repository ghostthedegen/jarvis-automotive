# Garage Records

Customers, their vehicles and what they bought, kept in an Excel workbook on
the garage's own computer and managed by talking to JARVIS. This is phase one
of a garage CRM: Excel is the record store, behind a record layer a CRM or
database can later be connected to without changing how requests are
understood.

## What it does

- **Workbooks.** Create a new garage workbook, or import an existing `.xlsx`
  (it is copied in; the original is never written). Export a copy anywhere.
  A new workbook has four sheets: **Customers**, **Vehicles**, **Purchases**
  and **Activity Log**.
- **Requests in words**, typed or spoken:
  - "Add a new customer called James Wilson" (optionally "with phone … and email …")
  - "Add James Wilson, phone 07700 900123, number plate GK53 UJL" — customer
    and vehicle in one preview (see below). Also "his plate is …",
    "registration …", "reg …", "his car is …", "she drives a Ford Focus, reg …";
    a spoken plate may be run together or spelled out ("g k 5 3 u j l")
  - "Add a 2018 Ford Focus to James Wilson's vehicles" / "…registration AB18 XYZ to this customer"
  - "Update this vehicle's mileage to 87,000" / "Set the mileage on AB12 CDE to 92k"
  - "Change James Wilson's phone number to …"
  - "Link AB12 CDE to James Wilson"
  - "Find customer James" / "Find vehicle AB12CDE"
  - "Show me all purchases belonging to this customer" / "Show James Wilson's history"
  - "Search purchases for brake pads"
  - "Upload a receipt" / "Add this uploaded purchase receipt to the customer's records"
  - "Confirm" / "Cancel" (only while a preview is showing), "Undo that"
- **Receipts.** Upload a PDF or a photo (JPEG, PNG, WebP). Merchant, receipt
  number, date, items, quantities, prices, VAT, total, customer reference and
  registration are read where present, each marked **Confirmed**,
  **Uncertain** or **Not found**. The original file is kept with the purchase.
- **Garage Records section** in the interface (top tab and the Records item in
  the side bar): Customers, Vehicles, Purchases, Upload Receipt, Activity
  History, Import Excel, Export Excel.

## How a request becomes a change

```
  typed / spoken ──► src/lib/garage/commands.ts ──┐   recognised here: nothing sent to the model
                         (local, deterministic)   │
  anything else ──► model ──► garage_action ──────┤   bridge/garage.mjs: can only PROPOSE
                                                  ▼
                       src/garageStore.ts propose()   "this customer" → the record on screen
                                                  ▼
             garage/host.mjs ─► actions.mjs (zod, strict) ─► planner.mjs (pure)
                                                  ▼
                       preview on screen: every field before → after,
                       duplicates, warnings, blocked reasons
                                                  ▼
                         mechanic presses Confirm (or says "confirm")
                                                  ▼
             store.mjs commit(), under a lock file: hash unchanged? Excel not
             holding it? apply, re-read & verify cell by cell, backup, check
             Excel and the hash once more, atomic rename, journal
```

The model never writes. It has one tool, `garage_action`, whose only effect is
to put a preview on screen; the result it gets back is a sentence such as
"Preview shown … waiting for the mechanic to confirm. Nothing has been saved
yet." — never record contents. All writes are done by the deterministic code
in `garage/`.

Where the store lives:

| | Desktop app (Windows) | Browser (`npm start`) |
|---|---|---|
| Host | Electron main process, over IPC (`desktop/lib/garage.cjs`) | the bridge, `POST /garage` (origin-checked) |
| Folder | `%APPDATA%\JARVIS\garage` | `~/.jarvis/garage` (or `JARVIS_GARAGE_DIR`) |
| Export | native Save dialog | download |

```
garage/
  state.json              which workbooks exist, which is open
  workbooks/WB-….xlsx     the workbooks
  backups/WB-…/           a copy taken before every change (oldest beyond 60 moved to older/, never deleted)
  journal/WB-….jsonl      what each confirmed operation changed, for reversal
  receipts/RCPT-….pdf     original receipts, named by content hash
```

## What needs confirmation

Every write: adding or changing a customer, vehicle or purchase, linking a
vehicle, adding a receipt, reversing an operation, restoring a backup. Reads
(find, show history, search purchases) need none.

Some previews need a second, explicit tick before Confirm is enabled: a
likely duplicate (same name; same date and total), a mileage lower than the
one recorded, moving a vehicle between customers, totals that do not add up,
and receipt values marked Uncertain.

Some are refused outright: an exact duplicate (same phone or email; same
registration or VIN; same receipt file; same merchant and receipt number), a
purchase against another customer's vehicle, a change to a row whose ID is
missing or repeated, overwriting a cell that holds a formula, and any write
to a workbook that is read-only (below).

Nothing is ever deleted. Reversing an addition marks the record **Voided**
(kept in the sheet, hidden from searches); reversing an edit puts back what
was there. A reversal is refused if:

- the record is not exactly as that operation left it (a digest of the
  record is journalled after every write, so an edit made in Excel counts
  even if it left the Version alone);
- it would break the same rules as a fresh edit (a phone, email,
  registration or VIN another record now has; a link to a customer who has
  gone);
- it would void a customer or vehicle that has vehicles or purchases
  recorded against it since;
- a backup has been restored since, or the ID now appears on more than one row.

### A customer and their vehicle at once

"Add James Wilson, phone 07700 900123, number plate GK53 UJL" is one preview
and one confirmation. A registration is enough; make, model and VIN are
optional. Who the vehicle goes to is decided by the workbook, not guessed:

- a customer whose phone or email matches **and** whose name matches → the
  vehicle is added to them; nothing about them is changed, and any detail
  said that differs from their record is shown and needs a tick;
- a phone or email on file under a **different** name → nothing is planned;
  the mechanic is shown that customer and chooses them or checks the number;
- the name alone matching a customer, with no phone or email said → the
  mechanic chooses from the matches (or says a phone number to add a new one);
- the same name with a different phone or email → a new customer, flagged as
  a possible duplicate that needs a tick;
- otherwise → a new customer and the vehicle, linked.

A registration or VIN already recorded blocks the whole thing. Both records
go into the workbook in the same save, so a failure leaves neither; reversing
the operation voids both.

The operations journal is read line by line: a line torn by a crash is
skipped and counted on the Activity tab, and the rest stay reversible.

## Spreadsheet formats and safety

- **Supported:** `.xlsx` (Office Open XML workbook).
- **Refused at import:** `.xls`, `.xlsb`, password-protected workbooks, damaged
  or non-workbook files, and workbooks with no **Customers** sheet or without
  the required columns (`Customer ID` and `Name`). Nothing is imported.
- **Read-only (viewable, never written):** workbooks containing anything the
  Excel library cannot round-trip — macros, charts, pivot tables, slicers,
  drawings/pictures/shapes, Excel tables, external links or data
  connections, threaded comments, dynamic-array formulas, form/ActiveX
  controls, sheet or structure protection. The reason is shown.
  Inside each sheet's XML, every top-level element is checked against the
  ones the library is known to write back; anything else — sparklines and
  other Excel 2010+ extensions, scenarios, protected ranges, or an element
  nobody has listed — makes the workbook read-only too. (The cell-by-cell
  check after a write compares two parses, so it cannot see what the parser
  silently dropped; this check is what covers that.)
- **Existing content is preserved:** other sheets, extra columns, formulas,
  number formats, fonts, fills, borders, merges and widths. Missing garage
  sheets or columns are added (sheets at the end, columns to the right).
  After every write the new file is re-read and compared cell by cell with
  the old one; any change outside the intended cells aborts the write.
- **No macros or formulas are executed.** Formulas are carried as text with
  Excel's cached result.
- **Formula injection:** values are always written as string cells (never
  evaluated by Excel), and free text beginning with `= + - @` (including
  full-width forms) is prefixed with `'` so it stays inert if exported to CSV.
  Names and phone numbers starting with those characters are refused.
- **Leading zeros:** phone numbers, registrations, postcodes and IDs are text
  cells in Text format (`@`).
- **Validation:** UK day-first dates (impossible and future dates refused),
  money as integer pence (negative and >2 decimal places refused),
  registrations, VINs (ISO 3779), years, mileage, emails, phones, IDs.
- **Files open in Excel:** a write is refused if Excel's owner file (`~$…`) is
  present or Windows reports the workbook locked; the file on disk is
  unchanged. Every save is a temporary file plus rename, so the workbook is
  always either the old or the new version.
- **Two JARVIS processes on one folder** take turns through a lock file
  (`workbooks/WB-….lock`; one older than two minutes is treated as left by
  a crash). Excel and the file's hash are checked again just before the
  rename. A program that ignores both and saves in that last instant cannot
  be excluded by any check of this kind.

## Privacy

- Receipts and workbooks never go to an AI service. Receipt text is read on
  this computer (pdf.js for PDFs; Tesseract, from the app's own files, for
  scans and photos) and is never sent to the model.
- The common commands are understood locally, so the customer's name and
  details in them are not sent either. Only requests the local parser does
  not recognise go to the model, as the user's own words.
- Logs carry operation and record IDs, never contact details. The Activity
  Log sheet records which contact field changed, not its value.
- The browser build's `/garage` route answers only requests from this
  computer (loopback), and only from a trusted page Origin. The Origin
  check alone would stop other web pages but not other programs on the
  network, which can send any Origin they like, and the bridge listens on
  every interface unless `JARVIS_BRIDGE_HOST` is set.

## Connecting a CRM (later)

The natural-language layer only ever produces actions (`garage/actions.mjs`)
and the planner only needs records shaped as in `garage/schema.mjs`. The
workbook is one implementation of "load the records, apply these changes".
To add a CRM:

1. **A second record store.** Implement load/apply against the CRM (or a
   database) with the same record shape. `planner.mjs`, `actions.mjs`,
   commands and the UI are unchanged.
2. **Identity.** Every record already has a stable local ID (`CUS-…`,
   `VEH-…`, `PUR-…`) that is never reused, and an empty **CRM ID** column. A
   sync links records by writing the CRM's ID into it; matching is by CRM ID
   first, never by name.
3. **First link, without duplicates.** Before creating anything in the CRM,
   match on the same natural keys used for duplicate detection here —
   normalised phone or email for customers, registration or VIN for
   vehicles, merchant + receipt number or receipt hash for purchases — and
   send ambiguous matches to the mechanic, exactly as ambiguous names are now.
4. **Conflicts.** Each record has a **Version** that increments on every
   change and an **Updated** timestamp. A sync applies an edit only against
   the version it last saw (optimistic concurrency); if both sides changed,
   it is queued for the mechanic, never silently overwritten. The journal
   already records field-level before/after for each operation.
5. **Choosing the source of truth** per field (e.g. contact details from the
   CRM, mileage from the workshop) is a sync setting, not a change here.

No CRM syncing exists yet.

## Code

| | |
|---|---|
| `garage/` | record host (Node): validation, schema, workbook I/O, planner, store, IPC/HTTP dispatcher |
| `bridge/garage.mjs` | the model's `garage_action` tool; `/garage` for the browser build |
| `desktop/lib/garage.cjs` | IPC, Save dialog, receipt opening; `garage-host.cjs` is bundled at package time |
| `src/lib/garage/` | client, local command parser, receipt parser, PDF/OCR extraction |
| `src/garageStore.ts`, `src/ui/GarageRecords.tsx` | the Garage Records section |

Tests: `garage/garage.test.mjs`, `src/lib/garage/*.test.ts`, and the `garage`
step of the desktop self-test (`npm run desktop:selftest`), which runs the
workflows inside the packaged app on Windows and checks the workbook in
Microsoft Excel.
