/**
 * @fileoverview Programmatic trigger management for WorkspaceWebhookBridge.
 * Allows users to install or remove Gmail polling and Google Sheets triggers
 * with a single function execution from the Apps Script editor.
 */

/**
 * Valid minute intervals accepted by Apps Script `ClockTriggerBuilder.everyMinutes()`.
 * @const {number[]}
 * @private
 */
const VALID_MINUTE_INTERVALS_ = [1, 5, 10, 15, 30];

/**
 * Handler function names managed by WorkspaceWebhookBridge.
 * @const {string[]}
 * @private
 */
const MANAGED_TRIGGER_HANDLERS_ = ['checkNewEmails', 'onFormSubmit', 'onSheetChange'];

/**
 * Installs all required WorkspaceWebhookBridge triggers idempotently:
 * 1. Time-driven trigger for `checkNewEmails` (Gmail polling).
 * 2. Spreadsheet `onFormSubmit` and `onChange` (`onSheetChange`) triggers
 *    when the project is container-bound to a Google Spreadsheet.
 *
 * Existing managed triggers are replaced to prevent duplicate executions.
 *
 * @return {{ gmailTriggerId: string, sheetTriggersInstalled: boolean, intervalMinutes: number }}
 *   Summary of created triggers.
 */
function installTriggers() {
  const config = getConfig();
  removeManagedTriggers_();

  const intervalMinutes = normalizeTriggerMinutes_(config.gmailPollIntervalMinutes);
  const gmailTrigger = ScriptApp.newTrigger('checkNewEmails')
    .timeBased()
    .everyMinutes(intervalMinutes)
    .create();

  console.info(
    `[Triggers] Installed Gmail polling trigger (every ${intervalMinutes} minute(s)): ${gmailTrigger.getUniqueId()}`
  );

  let sheetTriggersInstalled = false;
  const activeSpreadsheet = getActiveSpreadsheetSafe_();

  if (activeSpreadsheet) {
    syncSheetRowBaselines();

    const formTrigger = ScriptApp.newTrigger('onFormSubmit')
      .forSpreadsheet(activeSpreadsheet)
      .onFormSubmit()
      .create();

    const changeTrigger = ScriptApp.newTrigger('onSheetChange')
      .forSpreadsheet(activeSpreadsheet)
      .onChange()
      .create();

    sheetTriggersInstalled = true;
    console.info(
      `[Triggers] Installed Sheet triggers on "${activeSpreadsheet.getName()}": ` +
        `onFormSubmit (${formTrigger.getUniqueId()}), onSheetChange (${changeTrigger.getUniqueId()})`
    );
  } else {
    console.info(
      '[Triggers] Script is standalone (no active Spreadsheet). ' +
        'Skipped Sheet triggers; bind this script to a Google Sheet (Extensions > Apps Script) to enable Sheet/Form monitoring.'
    );
  }

  return {
    gmailTriggerId: gmailTrigger.getUniqueId(),
    sheetTriggersInstalled,
    intervalMinutes,
  };
}

/**
 * Removes all installable triggers associated with this Apps Script project.
 *
 * @return {number} Number of triggers deleted.
 */
function removeAllTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach((trigger) => {
    ScriptApp.deleteTrigger(trigger);
  });

  console.info(`[Triggers] Removed ${triggers.length} trigger(s) from project.`);
  return triggers.length;
}

/**
 * Lists all active project triggers for debugging and verification.
 *
 * @return {Array<{ id: string, handler: string, eventType: string, source: string }>}
 *   Active trigger metadata.
 */
function listTriggers() {
  const triggers = ScriptApp.getProjectTriggers().map((trigger) => ({
    id: trigger.getUniqueId(),
    handler: trigger.getHandlerFunction(),
    eventType: String(trigger.getEventType()),
    source: String(trigger.getTriggerSource()),
  }));

  console.info(`[Triggers] Active triggers (${triggers.length}): ${JSON.stringify(triggers)}`);
  return triggers;
}

/**
 * Deletes only triggers whose handler function belongs to WorkspaceWebhookBridge.
 *
 * @return {number} Number of managed triggers deleted.
 * @private
 */
function removeManagedTriggers_() {
  const triggers = ScriptApp.getProjectTriggers();
  let removedCount = 0;

  triggers.forEach((trigger) => {
    if (MANAGED_TRIGGER_HANDLERS_.includes(trigger.getHandlerFunction())) {
      ScriptApp.deleteTrigger(trigger);
      removedCount += 1;
    }
  });

  if (removedCount > 0) {
    console.info(`[Triggers] Cleaned up ${removedCount} existing managed trigger(s).`);
  }
  return removedCount;
}

/**
 * Maps an arbitrary minute interval to a supported Apps Script ClockTriggerBuilder interval
 * (`1`, `5`, `10`, `15`, or `30` minutes).
 *
 * @param {number} requestedMinutes Configured polling interval in minutes.
 * @return {number} Nearest valid Apps Script minute interval.
 * @private
 */
function normalizeTriggerMinutes_(requestedMinutes) {
  const target = Number.isFinite(requestedMinutes) && requestedMinutes > 0 ? requestedMinutes : 5;
  let closest = VALID_MINUTE_INTERVALS_[0];
  let smallestDiff = Math.abs(target - closest);

  VALID_MINUTE_INTERVALS_.forEach((candidate) => {
    const diff = Math.abs(target - candidate);
    if (diff < smallestDiff) {
      smallestDiff = diff;
      closest = candidate;
    }
  });

  if (closest !== target) {
    console.warn(
      `[Triggers] GMAIL_POLL_INTERVAL_MINUTES=${target} is not supported by Apps Script; using ${closest} minute(s).`
    );
  }

  return closest;
}

/**
 * Safely retrieves the active Spreadsheet when container-bound, returning null for standalone scripts.
 *
 * @return {?GoogleAppsScript.Spreadsheet.Spreadsheet} Active spreadsheet or null.
 * @private
 */
function getActiveSpreadsheetSafe_() {
  try {
    return SpreadsheetApp.getActiveSpreadsheet();
  } catch (err) {
    return null;
  }
}
