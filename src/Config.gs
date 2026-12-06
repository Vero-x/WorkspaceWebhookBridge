/**
 * @fileoverview Centralized configuration management for WorkspaceWebhookBridge.
 * Reads all secrets and runtime settings from PropertiesService (Script Properties)
 * so credentials are never hardcoded in source files.
 */

/**
 * Default script property values used when initializing a new deployment.
 * Replace placeholder values in Project Settings > Script Properties.
 * @const {Object<string, string>}
 * @private
 */
const DEFAULT_SCRIPT_PROPERTIES_ = {
  TELEGRAM_BOT_TOKEN: 'YOUR_TELEGRAM_BOT_TOKEN',
  TELEGRAM_CHAT_ID: 'YOUR_TELEGRAM_CHAT_ID',
  DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/YOUR_WEBHOOK_ID/YOUR_WEBHOOK_TOKEN',
  SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/YOUR/WEBHOOK/URL',
  WHATSAPP_ACCESS_TOKEN: 'YOUR_WHATSAPP_ACCESS_TOKEN',
  WHATSAPP_PHONE_NUMBER_ID: 'YOUR_WHATSAPP_PHONE_NUMBER_ID',
  WHATSAPP_RECIPIENT_PHONE: 'YOUR_WHATSAPP_RECIPIENT_PHONE',
  WHATSAPP_TEMPLATE_NAME: '',
  GMAIL_SEARCH_QUERY: 'is:unread label:alerts',
  ENABLED_PLATFORMS: 'telegram,discord,slack',
  GMAIL_PROCESSED_LABEL: 'WebhookBridge/Processed',
  GMAIL_POLL_INTERVAL_MINUTES: '5',
  GMAIL_MAX_THREADS_PER_RUN: '20',
  ACCOUNT_LABEL: '',
  WATCHED_SHEET_NAMES: '',
  RETRY_MAX_ATTEMPTS: '3',
  RETRY_BASE_DELAY_MS: '1000',
};

/**
 * Initializes Script Properties with required placeholder keys and default values.
 * Existing configured values are preserved unless `overwrite` is explicitly true.
 *
 * Run this once from the Apps Script editor, then fill in your webhook credentials
 * under Project Settings > Script Properties.
 *
 * @param {boolean} [overwrite=false] Set to true to reset all properties to defaults.
 * @return {Object<string, string>} The resulting script properties map.
 */
function setupProperties(overwrite = false) {
  const scriptProps = PropertiesService.getScriptProperties();
  const existing = scriptProps.getProperties();
  const updates = {};
  const initializedKeys = [];

  Object.keys(DEFAULT_SCRIPT_PROPERTIES_).forEach((key) => {
    const hasValue = Object.prototype.hasOwnProperty.call(existing, key) && existing[key] !== '';
    if (overwrite || !hasValue) {
      updates[key] = DEFAULT_SCRIPT_PROPERTIES_[key];
      initializedKeys.push(key);
    }
  });

  if (Object.keys(updates).length > 0) {
    scriptProps.setProperties(updates, false);
  }

  const finalProps = scriptProps.getProperties();
  console.info(
    `[Config] setupProperties complete. Initialized/updated keys: ${
      initializedKeys.length > 0 ? initializedKeys.join(', ') : 'none (all already set)'
    }`
  );
  console.info(
    '[Config] Next step: Open Project Settings > Script Properties and replace placeholder values.'
  );

  return finalProps;
}

/**
 * Loads and parses runtime configuration from Script Properties.
 *
 * @return {{
 *   telegramBotToken: string,
 *   telegramChatId: string,
 *   discordWebhookUrl: string,
 *   slackWebhookUrl: string,
 *   whatsappAccessToken: string,
 *   whatsappPhoneNumberId: string,
 *   whatsappRecipientPhone: string,
 *   whatsappTemplateName: string,
 *   gmailSearchQuery: string,
 *   gmailProcessedLabel: string,
 *   gmailPollIntervalMinutes: number,
 *   gmailMaxThreadsPerRun: number,
 *   ACCOUNT_LABEL: string,
 *   accountLabel: string,
 *   enabledPlatforms: string[],
 *   watchedSheetNames: string[],
 *   retryMaxAttempts: number,
 *   retryBaseDelayMs: number
 * }} Parsed configuration object.
 */
function getConfig() {
  const props = PropertiesService.getScriptProperties().getProperties();

  const readString = (key, fallback = '') => {
    const raw = props[key];
    return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : fallback;
  };

  const readPositiveInt = (key, fallback) => {
    const parsed = parseInt(props[key], 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  };

  const parseCsv = (raw) =>
    raw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

  const enabledPlatformsRaw = readString(
    'ENABLED_PLATFORMS',
    DEFAULT_SCRIPT_PROPERTIES_.ENABLED_PLATFORMS
  );
  const watchedSheetsRaw = readString(
    'WATCHED_SHEET_NAMES',
    DEFAULT_SCRIPT_PROPERTIES_.WATCHED_SHEET_NAMES
  );

  return {
    telegramBotToken: readString('TELEGRAM_BOT_TOKEN'),
    telegramChatId: readString('TELEGRAM_CHAT_ID'),
    discordWebhookUrl: readString('DISCORD_WEBHOOK_URL'),
    slackWebhookUrl: readString('SLACK_WEBHOOK_URL'),
    whatsappAccessToken: readString('WHATSAPP_ACCESS_TOKEN'),
    whatsappPhoneNumberId: readString('WHATSAPP_PHONE_NUMBER_ID'),
    whatsappRecipientPhone: readString('WHATSAPP_RECIPIENT_PHONE'),
    whatsappTemplateName: readString('WHATSAPP_TEMPLATE_NAME'),
    gmailSearchQuery: readString(
      'GMAIL_SEARCH_QUERY',
      DEFAULT_SCRIPT_PROPERTIES_.GMAIL_SEARCH_QUERY
    ),
    gmailProcessedLabel: readString(
      'GMAIL_PROCESSED_LABEL',
      DEFAULT_SCRIPT_PROPERTIES_.GMAIL_PROCESSED_LABEL
    ),
    gmailPollIntervalMinutes: readPositiveInt('GMAIL_POLL_INTERVAL_MINUTES', 5),
    gmailMaxThreadsPerRun: readPositiveInt('GMAIL_MAX_THREADS_PER_RUN', 20),
    ACCOUNT_LABEL: readString('ACCOUNT_LABEL'),
    accountLabel: readString('ACCOUNT_LABEL'),
    enabledPlatforms: parseCsv(enabledPlatformsRaw).map((p) => p.toLowerCase()),
    watchedSheetNames: parseCsv(watchedSheetsRaw),
    retryMaxAttempts: readPositiveInt('RETRY_MAX_ATTEMPTS', 3),
    retryBaseDelayMs: readPositiveInt('RETRY_BASE_DELAY_MS', 1000),
  };
}

/**
 * Checks whether a configuration string is missing or still holds a placeholder value.
 *
 * @param {string} value Configuration value to inspect.
 * @return {boolean} True if empty or looks like an unedited placeholder.
 * @private
 */
function isPlaceholderValue_(value) {
  if (!value || typeof value !== 'string') {
    return true;
  }
  const normalized = value.trim();
  return (
    normalized === '' ||
    normalized.includes('YOUR_TELEGRAM_') ||
    normalized.includes('YOUR_WEBHOOK_') ||
    normalized.includes('YOUR_WHATSAPP_') ||
    normalized.includes('/YOUR/WEBHOOK/URL')
  );
}

/**
 * Validates current Script Properties and logs warnings for misconfigured platforms.
 *
 * @return {{ valid: boolean, warnings: string[], activePlatforms: string[] }} Validation summary.
 */
function validateConfig() {
  const config = getConfig();
  const warnings = [];
  const activePlatforms = [];

  if (config.enabledPlatforms.length === 0) {
    warnings.push('ENABLED_PLATFORMS is empty. No notifications will be dispatched.');
  }

  config.enabledPlatforms.forEach((platform) => {
    if (platform === 'telegram') {
      if (
        isPlaceholderValue_(config.telegramBotToken) ||
        isPlaceholderValue_(config.telegramChatId)
      ) {
        warnings.push('Telegram is enabled, but TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is unset.');
      } else {
        activePlatforms.push('telegram');
      }
    } else if (platform === 'discord') {
      if (isPlaceholderValue_(config.discordWebhookUrl)) {
        warnings.push('Discord is enabled, but DISCORD_WEBHOOK_URL is unset.');
      } else {
        activePlatforms.push('discord');
      }
    } else if (platform === 'slack') {
      if (isPlaceholderValue_(config.slackWebhookUrl)) {
        warnings.push('Slack is enabled, but SLACK_WEBHOOK_URL is unset.');
      } else {
        activePlatforms.push('slack');
      }
    } else if (platform === 'whatsapp') {
      if (
        isPlaceholderValue_(config.whatsappAccessToken) ||
        isPlaceholderValue_(config.whatsappPhoneNumberId) ||
        isPlaceholderValue_(config.whatsappRecipientPhone)
      ) {
        warnings.push(
          'WhatsApp is enabled, but WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, or WHATSAPP_RECIPIENT_PHONE is unset.'
        );
      } else {
        activePlatforms.push('whatsapp');
      }
    } else {
      warnings.push(`Unknown platform in ENABLED_PLATFORMS: "${platform}".`);
    }
  });

  if (warnings.length > 0) {
    warnings.forEach((warning) => console.warn(`[Config] ${warning}`));
  } else {
    console.info(`[Config] All enabled platforms configured: ${activePlatforms.join(', ')}`);
  }

  return {
    valid: warnings.length === 0 && activePlatforms.length > 0,
    warnings,
    activePlatforms,
  };
}

/**
 * Sends a test notification across all enabled platforms to verify webhook connectivity.
 * Run this directly from the Apps Script editor after configuring Script Properties.
 *
 * @return {{
 *   results: Object<string, { ok: boolean, statusCode: (number|null), error: (string|null) }>,
 *   successCount: number,
 *   failureCount: number
 * }} Dispatch results per platform.
 */
function testNotification() {
  validateConfig();

  const title = 'WorkspaceWebhookBridge Test Alert';
  const message =
    'Your Google Apps Script webhook bridge is configured and delivering notifications.';
  const fields = [
    { name: 'Environment', value: 'Google Apps Script (V8)', inline: true },
    { name: 'Status', value: 'Connected', inline: true },
    { name: 'Timestamp (UTC)', value: new Date().toISOString(), inline: false },
  ];
  const metadata = {
    source: 'Manual Test',
    eventType: 'TEST_PING',
    color: 0x2eb886,
    linkUrl: 'https://script.google.com',
    linkLabel: 'Open Apps Script',
  };

  const summary = broadcastNotification(title, message, fields, metadata);
  console.info(`[Config] testNotification result: ${JSON.stringify(summary)}`);
  return summary;
}
