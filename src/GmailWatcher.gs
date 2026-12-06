/**
 * @fileoverview Time-driven Gmail monitor for WorkspaceWebhookBridge.
 * Polls Gmail using a configurable search query, formats matching emails,
 * dispatches notifications, and prevents duplicate alerts via label + ID tracking.
 */

/**
 * Script Property key storing a bounded JSON array of recently processed Gmail keys.
 * @const {string}
 * @private
 */
const GMAIL_PROCESSED_IDS_PROP_ = 'GMAIL_PROCESSED_KEYS';

/**
 * Maximum number of processed message keys retained in Script Properties.
 * @const {number}
 * @private
 */
const MAX_STORED_GMAIL_KEYS_ = 200;

/**
 * Cache TTL in seconds (6 hours) for fast duplicate-alert suppression.
 * @const {number}
 * @private
 */
const GMAIL_CACHE_TTL_SECONDS_ = 21600;

/**
 * Polls Gmail for threads matching `GMAIL_SEARCH_QUERY`, broadcasts notifications for
 * unprocessed messages, and records processed state using both a Gmail label and ID cache.
 *
 * Designed to run on a time-driven trigger (installed via `installTriggers()`).
 *
 * @return {{ scanned: number, notified: number, skipped: number, failed: number }} Run summary.
 */
function checkNewEmails() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    console.warn('[GmailWatcher] Could not acquire lock; another checkNewEmails run is active.');
    return { scanned: 0, notified: 0, skipped: 0, failed: 0 };
  }

  const stats = { scanned: 0, notified: 0, skipped: 0, failed: 0 };

  try {
    const config = getConfig();
    if (!config.gmailSearchQuery) {
      console.warn('[GmailWatcher] GMAIL_SEARCH_QUERY is empty. Skipping Gmail check.');
      return stats;
    }

    if (config.enabledPlatforms.length === 0) {
      console.warn('[GmailWatcher] ENABLED_PLATFORMS is empty. Skipping Gmail check.');
      return stats;
    }

    const threads = GmailApp.search(config.gmailSearchQuery, 0, config.gmailMaxThreadsPerRun);
    stats.scanned = threads.length;

    if (threads.length === 0) {
      console.info(`[GmailWatcher] No threads matched query: "${config.gmailSearchQuery}".`);
      return stats;
    }

    const processedLabel = config.gmailProcessedLabel
      ? getOrCreateGmailLabel_(config.gmailProcessedLabel)
      : null;
    const accountIdentifier = resolveReceivingAccount_(config);
    const processedSet = loadProcessedGmailKeys_();
    const cache = CacheService.getScriptCache();

    // Process oldest-first so notifications arrive in chronological order.
    const orderedThreads = threads.slice().reverse();

    orderedThreads.forEach((thread) => {
      const threadId = thread.getId();
      const messages = thread.getMessages();
      if (!messages || messages.length === 0) {
        stats.skipped += 1;
        return;
      }

      const latestMessage = messages[messages.length - 1];
      const messageKey = `${threadId}:${latestMessage.getId()}`;

      if (isGmailMessageProcessed_(thread, messageKey, processedLabel, processedSet, cache)) {
        stats.skipped += 1;
        return;
      }

      const payload = buildEmailNotificationPayload_(
        thread,
        latestMessage,
        messages.length,
        accountIdentifier
      );
      const summary = broadcastNotification(
        payload.title,
        payload.message,
        payload.fields,
        payload.metadata
      );

      if (summary.successCount > 0) {
        markGmailMessageProcessed_(
          thread,
          messageKey,
          processedLabel,
          processedSet,
          cache
        );
        stats.notified += 1;
      } else {
        console.error(
          `[GmailWatcher] All webhook dispatches failed for thread ${threadId}; leaving unprocessed for retry.`
        );
        stats.failed += 1;
      }
    });

    saveProcessedGmailKeys_(processedSet);
    console.info(`[GmailWatcher] Run complete: ${JSON.stringify(stats)}`);
    return stats;
  } catch (err) {
    console.error(`[GmailWatcher] Error in checkNewEmails: ${err && err.stack ? err.stack : err}`);
    throw err;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Resets the stored processed-message ID history in Script Properties.
 * Useful during testing when you want to re-trigger alerts on existing messages.
 */
function clearProcessedEmailHistory() {
  PropertiesService.getScriptProperties().deleteProperty(GMAIL_PROCESSED_IDS_PROP_);
  console.info('[GmailWatcher] Cleared stored processed Gmail keys.');
}

/**
 * Extracts sender, subject, snippet, receiving account, attachments count, and deep link from a Gmail thread.
 *
 * @param {GoogleAppsScript.Gmail.GmailThread} thread Matched Gmail thread.
 * @param {GoogleAppsScript.Gmail.GmailMessage} latestMessage Most recent message in the thread.
 * @param {number} messageCount Total message count in the thread.
 * @param {string} [accountIdentifier='Primary Gmail'] Identifier of the receiving Gmail account.
 * @return {{
 *   title: string,
 *   message: string,
 *   fields: Array<{ name: string, value: string, inline: boolean }>,
 *   metadata: Object
 * }} Structured arguments for `broadcastNotification()`.
 * @private
 */
function buildEmailNotificationPayload_(
  thread,
  latestMessage,
  messageCount,
  accountIdentifier = 'Primary Gmail'
) {
  const subject = (latestMessage.getSubject() || thread.getFirstMessageSubject() || '(No Subject)').trim();
  const sender = (latestMessage.getFrom() || 'Unknown Sender').trim();
  const receivedAt = latestMessage.getDate() ? latestMessage.getDate().toISOString() : new Date().toISOString();
  const attachments = latestMessage.getAttachments({ includeInlineImages: false }) || [];
  const snippet = extractEmailSnippet_(latestMessage.getPlainBody(), 320);
  const threadUrl = `https://mail.google.com/mail/u/0/#all/${thread.getId()}`;

  const fields = [
    { name: 'Account', value: accountIdentifier, inline: true },
    { name: 'From', value: sender, inline: false },
    { name: 'Subject', value: subject, inline: false },
    { name: 'Received (UTC)', value: receivedAt, inline: true },
    { name: 'Messages in Thread', value: String(messageCount), inline: true },
  ];

  if (attachments.length > 0) {
    fields.push({
      name: 'Attachments',
      value: `${attachments.length} file(s)`,
      inline: true,
    });
  }

  return {
    title: `New Email Alert: ${subject}`,
    message: snippet || '(Empty message body)',
    fields,
    metadata: {
      source: 'Gmail',
      eventType: 'GMAIL_ALERT',
      color: 0xea4335,
      linkUrl: threadUrl,
      linkLabel: 'Open Email Thread',
      timestamp: receivedAt,
    },
  };
}

/**
 * Resolves a human-readable identifier for the receiving Gmail account.
 *
 * @param {Object} config Loaded configuration from `getConfig()`.
 * @return {string} Configured `ACCOUNT_LABEL`, active user email, or `'Primary Gmail'`.
 * @private
 */
function resolveReceivingAccount_(config) {
  if (config && (config.ACCOUNT_LABEL || config.accountLabel)) {
    return config.ACCOUNT_LABEL || config.accountLabel;
  }

  try {
    const email = Session.getActiveUser().getEmail();
    if (email) {
      return email;
    }
  } catch (err) {
    // Fall back when Session.getActiveUser() is restricted or unavailable.
  }

  return 'Primary Gmail';
}

/**
 * Produces a clean single-paragraph preview from a raw plain-text email body.
 *
 * @param {string} plainBody Raw plain-text email content.
 * @param {number} maxLength Maximum snippet length.
 * @return {string} Cleaned snippet string.
 * @private
 */
function extractEmailSnippet_(plainBody, maxLength) {
  if (!plainBody) {
    return '';
  }

  // Strip common quoted-reply markers and collapse excess whitespace.
  const withoutQuotes = String(plainBody)
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('>'))
    .join(' ');

  const collapsed = withoutQuotes.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(0, maxLength - 1))}…`;
}

/**
 * Checks whether a Gmail message has already been notified via CacheService,
 * Script Properties history, or the configured processed Gmail label.
 *
 * @param {GoogleAppsScript.Gmail.GmailThread} thread Gmail thread.
 * @param {string} messageKey Composite `<threadId>:<messageId>` key.
 * @param {?GoogleAppsScript.Gmail.GmailLabel} processedLabel Configured processed label, or null.
 * @param {Set<string>} processedSet In-memory set of recently processed keys.
 * @param {GoogleAppsScript.Cache.Cache} cache Script cache instance.
 * @return {boolean} True if already processed.
 * @private
 */
function isGmailMessageProcessed_(thread, messageKey, processedLabel, processedSet, cache) {
  if (processedSet.has(messageKey)) {
    return true;
  }

  if (cache.get(`gmail_${messageKey}`) === '1') {
    return true;
  }

  if (processedLabel) {
    const labelName = processedLabel.getName();
    const hasLabel = thread.getLabels().some((lbl) => lbl.getName() === labelName);
    if (hasLabel) {
      return true;
    }
  }

  return false;
}

/**
 * Marks a Gmail message as processed across Gmail labels, CacheService, and the key set.
 *
 * @param {GoogleAppsScript.Gmail.GmailThread} thread Gmail thread.
 * @param {string} messageKey Composite `<threadId>:<messageId>` key.
 * @param {?GoogleAppsScript.Gmail.GmailLabel} processedLabel Configured processed label, or null.
 * @param {Set<string>} processedSet In-memory set of recently processed keys.
 * @param {GoogleAppsScript.Cache.Cache} cache Script cache instance.
 * @private
 */
function markGmailMessageProcessed_(thread, messageKey, processedLabel, processedSet, cache) {
  processedSet.add(messageKey);
  cache.put(`gmail_${messageKey}`, '1', GMAIL_CACHE_TTL_SECONDS_);

  if (processedLabel) {
    thread.addLabel(processedLabel);
  }
}

/**
 * Retrieves an existing Gmail label or creates it if it does not exist.
 *
 * @param {string} labelName Target Gmail label name (supports nested paths like `Parent/Child`).
 * @return {GoogleAppsScript.Gmail.GmailLabel} Gmail label object.
 * @private
 */
function getOrCreateGmailLabel_(labelName) {
  const existing = GmailApp.getUserLabelByName(labelName);
  if (existing) {
    return existing;
  }
  console.info(`[GmailWatcher] Creating Gmail label: "${labelName}"`);
  return GmailApp.createLabel(labelName);
}

/**
 * Loads the bounded set of recently processed Gmail keys from Script Properties.
 *
 * @return {Set<string>} Set of `<threadId>:<messageId>` keys.
 * @private
 */
function loadProcessedGmailKeys_() {
  const raw = PropertiesService.getScriptProperties().getProperty(GMAIL_PROCESSED_IDS_PROP_);
  if (!raw) {
    return new Set();
  }

  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch (e) {
    console.warn('[GmailWatcher] Failed to parse stored processed Gmail keys; resetting.');
    return new Set();
  }
}

/**
 * Persists the most recent processed Gmail keys to Script Properties, capped at
 * `MAX_STORED_GMAIL_KEYS_` entries to remain safely under quota limits.
 *
 * @param {Set<string>} processedSet Set of `<threadId>:<messageId>` keys.
 * @private
 */
function saveProcessedGmailKeys_(processedSet) {
  const entries = Array.from(processedSet);
  const bounded =
    entries.length > MAX_STORED_GMAIL_KEYS_
      ? entries.slice(entries.length - MAX_STORED_GMAIL_KEYS_)
      : entries;

  PropertiesService.getScriptProperties().setProperty(
    GMAIL_PROCESSED_IDS_PROP_,
    JSON.stringify(bounded)
  );
}
