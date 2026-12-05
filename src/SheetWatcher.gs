/**
 * @fileoverview Google Sheets event handlers for form submissions and row additions.
 * Extracts header-to-value pairs for new rows and dispatches formatted alerts via Notifiers.gs.
 */

/**
 * Prefix used in Script Properties to track the last processed row index per sheet tab.
 * @const {string}
 * @private
 */
const SHEET_LAST_ROW_PROP_PREFIX_ = 'SHEET_LAST_ROW_';

/**
 * Maximum number of newly added rows to notify individually per change event
 * to avoid webhook rate limits during large bulk pastes.
 * @const {number}
 * @private
 */
const MAX_ROWS_PER_CHANGE_EVENT_ = 10;

/**
 * Installable trigger handler for Google Form submissions linked to a Spreadsheet.
 * Extracts column headers and submitted values, then dispatches to enabled webhooks.
 *
 * @param {GoogleAppsScript.Events.SheetsOnFormSubmit} e Form submit event object.
 */
function onFormSubmit(e) {
  if (!e) {
    console.warn('[SheetWatcher] onFormSubmit invoked without an event object.');
    return;
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    console.warn('[SheetWatcher] Could not acquire lock in onFormSubmit. Skipping.');
    return;
  }

  try {
    const config = getConfig();
    const range = e.range || null;
    const sheet = range ? range.getSheet() : null;
    const spreadsheet = sheet ? sheet.getParent() : SpreadsheetApp.getActiveSpreadsheet();

    if (sheet && !isWatchedSheet_(sheet.getName(), config.watchedSheetNames)) {
      return;
    }

    const rowNumber = range ? range.getRow() : null;
    const fields = extractFormSubmitFields_(e, sheet, range);

    if (fields.length === 0) {
      console.info('[SheetWatcher] Form submission contained no non-empty fields. Skipping.');
      return;
    }

    if (sheet && rowNumber) {
      setLastProcessedRow_(spreadsheet.getId(), sheet.getSheetId(), rowNumber);
    }

    const sheetLabel = sheet ? sheet.getName() : 'Form Responses';
    const spreadsheetName = spreadsheet ? spreadsheet.getName() : 'Google Sheets';
    const linkUrl =
      spreadsheet && sheet && rowNumber
        ? buildSheetRowUrl_(spreadsheet.getUrl(), sheet.getSheetId(), rowNumber)
        : spreadsheet
          ? spreadsheet.getUrl()
          : '';

    const title = `New Form Submission — ${sheetLabel}`;
    const message = rowNumber
      ? `A new response was recorded in "${spreadsheetName}" (Row ${rowNumber}).`
      : `A new form response was recorded in "${spreadsheetName}".`;

    broadcastNotification(title, message, fields, {
      source: 'Google Forms / Sheets',
      eventType: 'FORM_SUBMIT',
      color: 0x0f9d58,
      linkUrl,
      linkLabel: 'View Row in Sheet',
    });
  } catch (err) {
    console.error(`[SheetWatcher] Error in onFormSubmit: ${err && err.stack ? err.stack : err}`);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Installable `onChange` trigger handler for Google Sheets.
 * Detects newly appended/populated rows, maps row values against header row 1,
 * and broadcasts a notification for each new non-empty row.
 *
 * @param {GoogleAppsScript.Events.SheetsOnChange} e Sheet change event object.
 */
function onSheetChange(e) {
  if (!e || !e.source) {
    console.warn('[SheetWatcher] onSheetChange invoked without a valid event source.');
    return;
  }

  const relevantTypes = ['INSERT_ROW', 'EDIT'];
  if (e.changeType && !relevantTypes.includes(e.changeType)) {
    return;
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    console.warn('[SheetWatcher] Could not acquire lock in onSheetChange. Skipping.');
    return;
  }

  try {
    const config = getConfig();
    const spreadsheet = e.source;
    const sheets = spreadsheet.getSheets();

    sheets.forEach((sheet) => {
      if (!isWatchedSheet_(sheet.getName(), config.watchedSheetNames)) {
        return;
      }

      processNewRowsInSheet_(spreadsheet, sheet, e.changeType);
    });
  } catch (err) {
    console.error(`[SheetWatcher] Error in onSheetChange: ${err && err.stack ? err.stack : err}`);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Initializes stored row-count baselines for all sheets in the bound spreadsheet
 * so existing historical rows do not trigger notifications when triggers are installed.
 *
 * @return {number} Number of sheet baselines recorded.
 */
function syncSheetRowBaselines() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) {
    return 0;
  }

  const sheets = spreadsheet.getSheets();
  sheets.forEach((sheet) => {
    setLastProcessedRow_(spreadsheet.getId(), sheet.getSheetId(), sheet.getLastRow());
  });

  console.info(`[SheetWatcher] Synced row baselines for ${sheets.length} sheet(s).`);
  return sheets.length;
}

/**
 * Inspects a single sheet tab for newly populated rows since the last recorded row index.
 *
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} spreadsheet Parent spreadsheet.
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet Target sheet tab.
 * @param {string} [changeType] Event changeType (`INSERT_ROW`, `EDIT`, etc.).
 * @private
 */
function processNewRowsInSheet_(spreadsheet, sheet, changeType) {
  const spreadsheetId = spreadsheet.getId();
  const sheetId = sheet.getSheetId();
  const currentLastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();

  if (currentLastRow <= 1 || lastCol === 0) {
    setLastProcessedRow_(spreadsheetId, sheetId, currentLastRow);
    return;
  }

  const previousRow = getLastProcessedRow_(spreadsheetId, sheetId);

  // First observation without a baseline: avoid flooding historical rows unless a row was just inserted.
  if (previousRow === null) {
    if (changeType === 'INSERT_ROW') {
      notifySheetRowRange_(spreadsheet, sheet, currentLastRow, currentLastRow, lastCol);
    }
    setLastProcessedRow_(spreadsheetId, sheetId, currentLastRow);
    return;
  }

  if (currentLastRow <= previousRow) {
    // Handle row deletions gracefully by shrinking the stored baseline.
    if (currentLastRow < previousRow) {
      setLastProcessedRow_(spreadsheetId, sheetId, currentLastRow);
    }
    return;
  }

  const startRow = Math.max(2, previousRow + 1);
  notifySheetRowRange_(spreadsheet, sheet, startRow, currentLastRow, lastCol);
  setLastProcessedRow_(spreadsheetId, sheetId, currentLastRow);
}

/**
 * Reads headers and row values for a range of newly added rows and dispatches notifications.
 *
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet} spreadsheet Parent spreadsheet.
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet Sheet tab.
 * @param {number} startRow First 1-based row index to process (>= 2).
 * @param {number} endRow Last 1-based row index to process.
 * @param {number} lastCol Number of columns to read.
 * @private
 */
function notifySheetRowRange_(spreadsheet, sheet, startRow, endRow, lastCol) {
  const totalNewRows = endRow - startRow + 1;
  if (totalNewRows <= 0) {
    return;
  }

  const headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const rowsToNotify = Math.min(totalNewRows, MAX_ROWS_PER_CHANGE_EVENT_);
  const valuesMatrix = sheet.getRange(startRow, 1, rowsToNotify, lastCol).getDisplayValues();
  const sheetName = sheet.getName();
  const spreadsheetName = spreadsheet.getName();

  valuesMatrix.forEach((rowValues, offset) => {
    const rowNumber = startRow + offset;
    const fields = buildRowFields_(headers, rowValues);
    if (fields.length === 0) {
      return;
    }

    const title = `New Row Added — ${sheetName}`;
    const message = `Row ${rowNumber} was added to "${spreadsheetName}" (${sheetName}).`;
    const linkUrl = buildSheetRowUrl_(spreadsheet.getUrl(), sheet.getSheetId(), rowNumber);

    broadcastNotification(title, message, fields, {
      source: 'Google Sheets',
      eventType: 'SHEET_ROW_ADDED',
      color: 0x0f9d58,
      linkUrl,
      linkLabel: 'Open Row in Sheet',
    });
  });

  if (totalNewRows > MAX_ROWS_PER_CHANGE_EVENT_) {
    const omittedCount = totalNewRows - MAX_ROWS_PER_CHANGE_EVENT_;
    broadcastNotification(
      `Bulk Rows Added — ${sheetName}`,
      `${totalNewRows} total rows were added to "${spreadsheetName}". Showing first ${MAX_ROWS_PER_CHANGE_EVENT_}; ${omittedCount} additional row(s) were omitted to respect webhook rate limits.`,
      [
        { name: 'Row Range', value: `${startRow}–${endRow}`, inline: true },
        { name: 'Sheet', value: sheetName, inline: true },
      ],
      {
        source: 'Google Sheets',
        eventType: 'SHEET_BULK_SUMMARY',
        color: 0xf4b400,
        linkUrl: buildSheetRowUrl_(spreadsheet.getUrl(), sheet.getSheetId(), startRow),
        linkLabel: 'Open Sheet',
      }
    );
  }
}

/**
 * Extracts formatted header-value fields from a form submit event, preferring live
 * range display values and falling back to `e.namedValues` or `e.values`.
 *
 * @param {GoogleAppsScript.Events.SheetsOnFormSubmit} e Form submit event.
 * @param {?GoogleAppsScript.Spreadsheet.Sheet} sheet Target sheet tab if available.
 * @param {?GoogleAppsScript.Spreadsheet.Range} range Submitted row range if available.
 * @return {Array<{ name: string, value: string, inline: boolean }>} Formatted fields.
 * @private
 */
function extractFormSubmitFields_(e, sheet, range) {
  if (sheet && range) {
    const lastCol = Math.max(sheet.getLastColumn(), range.getNumColumns());
    const headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
    const rowValues = sheet.getRange(range.getRow(), 1, 1, lastCol).getDisplayValues()[0];
    const rangeFields = buildRowFields_(headers, rowValues);
    if (rangeFields.length > 0) {
      return rangeFields;
    }
  }

  if (e.namedValues && typeof e.namedValues === 'object') {
    return Object.keys(e.namedValues)
      .map((header) => {
        const valArray = e.namedValues[header];
        const joined = Array.isArray(valArray) ? valArray.join(', ').trim() : String(valArray || '');
        return {
          name: header.trim() || 'Field',
          value: joined,
          inline: joined.length <= 40,
        };
      })
      .filter((field) => field.value !== '');
  }

  if (Array.isArray(e.values)) {
    return e.values
      .map((val, idx) => ({
        name: `Column ${idx + 1}`,
        value: String(val || '').trim(),
        inline: String(val || '').length <= 40,
      }))
      .filter((field) => field.value !== '');
  }

  return [];
}

/**
 * Maps row headers and cell values into notification field objects, skipping empty cells.
 *
 * @param {string[]} headers Header row values from row 1.
 * @param {string[]} rowValues Display values from the target row.
 * @return {Array<{ name: string, value: string, inline: boolean }>} Non-empty field pairs.
 * @private
 */
function buildRowFields_(headers, rowValues) {
  const fields = [];
  const columnCount = Math.max(headers.length, rowValues.length);

  for (let i = 0; i < columnCount; i += 1) {
    const rawValue = rowValues[i] !== undefined && rowValues[i] !== null ? String(rowValues[i]).trim() : '';
    if (rawValue === '') {
      continue;
    }

    const rawHeader = headers[i] !== undefined && headers[i] !== null ? String(headers[i]).trim() : '';
    const fieldName = rawHeader || `Column ${i + 1}`;
    fields.push({
      name: fieldName,
      value: rawValue,
      inline: rawValue.length <= 40 && fieldName.length <= 24,
    });
  }

  return fields;
}

/**
 * Checks whether a sheet tab name matches the configured WATCHED_SHEET_NAMES filter.
 * When `watchedSheetNames` is empty, all sheet tabs are watched.
 *
 * @param {string} sheetName Name of the sheet tab.
 * @param {string[]} watchedSheetNames Configured allowlist of tab names.
 * @return {boolean} True if notifications should be sent for this sheet.
 * @private
 */
function isWatchedSheet_(sheetName, watchedSheetNames) {
  if (!Array.isArray(watchedSheetNames) || watchedSheetNames.length === 0) {
    return true;
  }
  const normalizedTarget = String(sheetName || '').trim().toLowerCase();
  return watchedSheetNames.some((name) => name.toLowerCase() === normalizedTarget);
}

/**
 * Builds a direct browser URL pointing to a specific sheet tab and row.
 *
 * @param {string} spreadsheetUrl Base spreadsheet URL.
 * @param {number} sheetId Numeric sheet tab ID (`gid`).
 * @param {number} rowNumber 1-based row index.
 * @return {string} Deep link URL to the row.
 * @private
 */
function buildSheetRowUrl_(spreadsheetUrl, sheetId, rowNumber) {
  const baseUrl = String(spreadsheetUrl || '').split('#')[0];
  return `${baseUrl}#gid=${sheetId}&range=A${rowNumber}`;
}

/**
 * Reads the last processed row index for a sheet from Script Properties.
 *
 * @param {string} spreadsheetId Spreadsheet ID.
 * @param {number} sheetId Sheet tab ID.
 * @return {?number} Stored row number, or null if not yet initialized.
 * @private
 */
function getLastProcessedRow_(spreadsheetId, sheetId) {
  const key = `${SHEET_LAST_ROW_PROP_PREFIX_}${spreadsheetId}_${sheetId}`;
  const raw = PropertiesService.getScriptProperties().getProperty(key);
  if (raw === null || raw === '') {
    return null;
  }
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Persists the last processed row index for a sheet in Script Properties.
 *
 * @param {string} spreadsheetId Spreadsheet ID.
 * @param {number} sheetId Sheet tab ID.
 * @param {number} rowNumber Last processed 1-based row number.
 * @private
 */
function setLastProcessedRow_(spreadsheetId, sheetId, rowNumber) {
  const key = `${SHEET_LAST_ROW_PROP_PREFIX_}${spreadsheetId}_${sheetId}`;
  PropertiesService.getScriptProperties().setProperty(key, String(rowNumber));
}
