/**
 * @fileoverview Modular webhook notification dispatchers for Telegram, Discord, Slack, and WhatsApp.
 * Uses UrlFetchApp with exponential-backoff retry logic, platform-specific rich formatting,
 * and isolated error handling so one platform failure never blocks others.
 */

/**
 * Default accent color (Google Blue) used for rich embeds.
 * @const {number}
 * @private
 */
const DEFAULT_EMBED_COLOR_ = 0x4285f4;

/**
 * Meta Graph API version used for WhatsApp Cloud API requests.
 * @const {string}
 * @private
 */
const WHATSAPP_GRAPH_API_VERSION_ = 'v21.0';

/**
 * Broadcasts a structured notification to all platforms enabled in ENABLED_PLATFORMS.
 * Each platform runs independently inside a try/catch block for graceful failure isolation.
 *
 * @param {string} title Short headline for the notification.
 * @param {string} message Main summary or body text.
 * @param {Array<{ name: string, value: string, inline?: boolean }>} [fields=[]] Key-value details.
 * @param {{
 *   source?: string,
 *   eventType?: string,
 *   color?: number,
 *   linkUrl?: string,
 *   linkLabel?: string,
 *   timestamp?: string
 * }} [metadata={}] Optional contextual metadata.
 * @return {{
 *   results: Object<string, { ok: boolean, statusCode: (number|null), error: (string|null) }>,
 *   successCount: number,
 *   failureCount: number
 * }} Summary of delivery outcomes per enabled platform.
 */
function broadcastNotification(title, message, fields = [], metadata = {}) {
  const config = getConfig();
  const normalizedFields = normalizeFields_(fields);
  const normalizedMeta = normalizeMetadata_(metadata);
  const results = {};
  let successCount = 0;
  let failureCount = 0;

  if (config.enabledPlatforms.length === 0) {
    console.warn('[Notifiers] No platforms enabled in ENABLED_PLATFORMS. Skipping broadcast.');
    return { results, successCount, failureCount };
  }

  const dispatchers = {
    telegram: () => sendToTelegram(title, message, normalizedFields, normalizedMeta, config),
    discord: () => sendToDiscord(title, message, normalizedFields, normalizedMeta, config),
    slack: () => sendToSlack(title, message, normalizedFields, normalizedMeta, config),
    whatsapp: () => sendToWhatsApp(title, message, normalizedFields, normalizedMeta, config),
  };

  config.enabledPlatforms.forEach((platform) => {
    const dispatchFn = dispatchers[platform];
    if (!dispatchFn) {
      const errorMsg = `Unsupported platform "${platform}" in ENABLED_PLATFORMS.`;
      console.warn(`[Notifiers] ${errorMsg}`);
      results[platform] = { ok: false, statusCode: null, error: errorMsg };
      failureCount += 1;
      return;
    }

    try {
      const response = dispatchFn();
      results[platform] = {
        ok: true,
        statusCode: response.statusCode,
        error: null,
      };
      successCount += 1;
    } catch (err) {
      const errorMsg = err && err.message ? err.message : String(err);
      console.error(`[Notifiers] Failed to notify ${platform}: ${errorMsg}`);
      results[platform] = {
        ok: false,
        statusCode: err && typeof err.statusCode === 'number' ? err.statusCode : null,
        error: errorMsg,
      };
      failureCount += 1;
    }
  });

  return { results, successCount, failureCount };
}

/**
 * Dispatches a formatted HTML message to Telegram via the Bot API.
 *
 * @param {string} title Notification title.
 * @param {string} message Main body text.
 * @param {Array<{ name: string, value: string, inline?: boolean }>} [fields=[]] Key-value details.
 * @param {Object} [metadata={}] Optional metadata (`source`, `linkUrl`, `linkLabel`, `timestamp`).
 * @param {Object} [configOverride] Optional pre-loaded config from `getConfig()`.
 * @return {{ statusCode: number, body: string }} HTTP response summary.
 */
function sendToTelegram(title, message, fields = [], metadata = {}, configOverride = null) {
  const config = configOverride || getConfig();

  if (
    isPlaceholderValue_(config.telegramBotToken) ||
    isPlaceholderValue_(config.telegramChatId)
  ) {
    throw new Error('Telegram credentials (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID) are not configured.');
  }

  const normalizedFields = normalizeFields_(fields);
  const meta = normalizeMetadata_(metadata);
  const lines = [`<b>${escapeHtml_(truncateText_(title || 'Notification', 256))}</b>`];

  if (message) {
    lines.push('', escapeHtml_(truncateText_(message, 2000)));
  }

  if (normalizedFields.length > 0) {
    lines.push('');
    normalizedFields.forEach((field) => {
      lines.push(`• <b>${escapeHtml_(field.name)}:</b> ${escapeHtml_(field.value)}`);
    });
  }

  const footerParts = [];
  if (meta.source) {
    footerParts.push(`Source: ${escapeHtml_(meta.source)}`);
  }
  if (meta.timestamp) {
    footerParts.push(escapeHtml_(meta.timestamp));
  }

  if (meta.linkUrl) {
    const safeUrl = escapeHtml_(meta.linkUrl);
    const safeLabel = escapeHtml_(meta.linkLabel || 'Open Resource');
    lines.push('', `<a href="${safeUrl}">${safeLabel}</a>`);
  }

  if (footerParts.length > 0) {
    lines.push('', `<i>${footerParts.join(' | ')}</i>`);
  }

  const formattedText = truncateText_(lines.join('\n'), 4096);
  const url = `https://api.telegram.org/bot${encodeURIComponent(config.telegramBotToken)}/sendMessage`;
  const payload = {
    chat_id: config.telegramChatId,
    text: formattedText,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };

  return postJsonWithRetry_(
    url,
    payload,
    'Telegram',
    config.retryMaxAttempts,
    config.retryBaseDelayMs
  );
}

/**
 * Dispatches a rich Embed notification to a Discord webhook URL.
 *
 * @param {string} title Embed title.
 * @param {string} message Embed description.
 * @param {Array<{ name: string, value: string, inline?: boolean }>} [fields=[]] Embed fields.
 * @param {Object} [metadata={}] Optional metadata (`source`, `color`, `linkUrl`, `timestamp`).
 * @param {Object} [configOverride] Optional pre-loaded config from `getConfig()`.
 * @return {{ statusCode: number, body: string }} HTTP response summary.
 */
function sendToDiscord(title, message, fields = [], metadata = {}, configOverride = null) {
  const config = configOverride || getConfig();

  if (isPlaceholderValue_(config.discordWebhookUrl)) {
    throw new Error('DISCORD_WEBHOOK_URL is not configured.');
  }

  const normalizedFields = normalizeFields_(fields);
  const meta = normalizeMetadata_(metadata);

  // Discord allows at most 25 fields per embed.
  const embedFields = normalizedFields.slice(0, 25).map((field) => ({
    name: truncateText_(field.name, 256),
    value: truncateText_(field.value, 1024),
    inline: Boolean(field.inline),
  }));

  const embed = {
    title: truncateText_(title || 'Notification', 256),
    description: truncateText_(message || '', 4096),
    color: typeof meta.color === 'number' ? meta.color : DEFAULT_EMBED_COLOR_,
    fields: embedFields,
    timestamp: meta.timestamp,
    footer: {
      text: truncateText_(
        meta.source ? `WorkspaceWebhookBridge • ${meta.source}` : 'WorkspaceWebhookBridge',
        2048
      ),
    },
  };

  if (meta.linkUrl) {
    embed.url = meta.linkUrl;
  }

  const payload = {
    username: 'WorkspaceWebhookBridge',
    embeds: [embed],
  };

  return postJsonWithRetry_(
    config.discordWebhookUrl,
    payload,
    'Discord',
    config.retryMaxAttempts,
    config.retryBaseDelayMs
  );
}

/**
 * Dispatches a Block Kit notification to a Slack Incoming Webhook URL.
 *
 * @param {string} title Notification header.
 * @param {string} message Summary text.
 * @param {Array<{ name: string, value: string, inline?: boolean }>} [fields=[]] Key-value details.
 * @param {Object} [metadata={}] Optional metadata (`source`, `linkUrl`, `linkLabel`, `timestamp`).
 * @param {Object} [configOverride] Optional pre-loaded config from `getConfig()`.
 * @return {{ statusCode: number, body: string }} HTTP response summary.
 */
function sendToSlack(title, message, fields = [], metadata = {}, configOverride = null) {
  const config = configOverride || getConfig();

  if (isPlaceholderValue_(config.slackWebhookUrl)) {
    throw new Error('SLACK_WEBHOOK_URL is not configured.');
  }

  const normalizedFields = normalizeFields_(fields);
  const meta = normalizeMetadata_(metadata);

  const blocks = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: truncateText_(title || 'Notification', 150),
        emoji: true,
      },
    },
  ];

  if (message) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: truncateText_(escapeSlackMrkdwn_(message), 3000),
      },
    });
  }

  // Slack allows up to 10 fields per section block.
  for (let i = 0; i < normalizedFields.length; i += 10) {
    const chunk = normalizedFields.slice(i, i + 10);
    blocks.push({
      type: 'section',
      fields: chunk.map((field) => ({
        type: 'mrkdwn',
        text: truncateText_(
          `*${escapeSlackMrkdwn_(field.name)}*\n${escapeSlackMrkdwn_(field.value)}`,
          2000
        ),
      })),
    });
  }

  if (meta.linkUrl) {
    blocks.push({
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: {
            type: 'plain_text',
            text: truncateText_(meta.linkLabel || 'Open in Workspace', 75),
            emoji: true,
          },
          url: meta.linkUrl,
        },
      ],
    });
  }

  const contextElements = [];
  if (meta.source) {
    contextElements.push({
      type: 'mrkdwn',
      text: `*Source:* ${escapeSlackMrkdwn_(meta.source)}`,
    });
  }
  if (meta.eventType) {
    contextElements.push({
      type: 'mrkdwn',
      text: `*Event:* ${escapeSlackMrkdwn_(meta.eventType)}`,
    });
  }
  contextElements.push({
    type: 'mrkdwn',
    text: `*Time:* ${meta.timestamp}`,
  });

  blocks.push({
    type: 'context',
    elements: contextElements,
  });

  const payload = {
    text: truncateText_(`${title}${message ? `: ${message}` : ''}`, 1000),
    blocks,
  };

  return postJsonWithRetry_(
    config.slackWebhookUrl,
    payload,
    'Slack',
    config.retryMaxAttempts,
    config.retryBaseDelayMs
  );
}

/**
 * Dispatches a notification via the Meta WhatsApp Cloud API.
 * Supports both free-form text messages (default when `WHATSAPP_TEMPLATE_NAME` is empty)
 * and approved WhatsApp message templates (including `hello_world` or 2-parameter templates).
 *
 * @param {string} title Notification headline.
 * @param {string} message Summary body text.
 * @param {Array<{ name: string, value: string, inline?: boolean }>} [fields=[]] Key-value details.
 * @param {Object} [metadata={}] Optional metadata (`source`, `linkUrl`, `linkLabel`, `timestamp`).
 * @param {Object} [configOverride] Optional pre-loaded config from `getConfig()`.
 * @return {{ statusCode: number, body: string }} HTTP response summary.
 */
function sendToWhatsApp(title, message, fields = [], metadata = {}, configOverride = null) {
  const config = configOverride || getConfig();

  if (
    isPlaceholderValue_(config.whatsappAccessToken) ||
    isPlaceholderValue_(config.whatsappPhoneNumberId) ||
    isPlaceholderValue_(config.whatsappRecipientPhone)
  ) {
    throw new Error(
      'WhatsApp credentials (WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_RECIPIENT_PHONE) are not configured.'
    );
  }

  const normalizedFields = normalizeFields_(fields);
  const meta = normalizeMetadata_(metadata);
  const recipient = config.whatsappRecipientPhone.replace(/[^\d]/g, '');
  if (!recipient) {
    throw new Error('WHATSAPP_RECIPIENT_PHONE must contain digits (e.g., 15551234567).');
  }

  const lines = [`*${truncateText_(title || 'Notification', 256)}*`];
  if (message) {
    lines.push('', truncateText_(message, 2000));
  }
  if (normalizedFields.length > 0) {
    lines.push('');
    normalizedFields.forEach((field) => {
      lines.push(`• *${field.name}:* ${field.value}`);
    });
  }
  if (meta.linkUrl) {
    lines.push('', `${meta.linkLabel || 'Link'}: ${meta.linkUrl}`);
  }
  const footerParts = [];
  if (meta.source) {
    footerParts.push(`Source: ${meta.source}`);
  }
  if (meta.timestamp) {
    footerParts.push(meta.timestamp);
  }
  if (footerParts.length > 0) {
    lines.push('', `_${footerParts.join(' | ')}_`);
  }

  const formattedBody = truncateText_(lines.join('\n'), 4096);
  const url = `https://graph.facebook.com/${WHATSAPP_GRAPH_API_VERSION_}/${encodeURIComponent(
    config.whatsappPhoneNumberId
  )}/messages`;

  let payload;
  if (config.whatsappTemplateName) {
    const templateObj = {
      name: config.whatsappTemplateName,
      language: { code: 'en_US' },
    };

    // Meta's default `hello_world` template accepts no parameters; custom alert templates
    // receive title ({{1}}) and compact body summary ({{2}}) as body parameters.
    if (config.whatsappTemplateName.toLowerCase() !== 'hello_world') {
      const compactSummary = truncateText_(
        [message, ...normalizedFields.map((f) => `${f.name}: ${f.value}`)]
          .filter(Boolean)
          .join(' | '),
        1024
      );
      templateObj.components = [
        {
          type: 'body',
          parameters: [
            { type: 'text', text: truncateText_(title || 'Notification', 256) },
            { type: 'text', text: compactSummary || 'New Workspace event' },
          ],
        },
      ];
    }

    payload = {
      messaging_product: 'whatsapp',
      to: recipient,
      type: 'template',
      template: templateObj,
    };
  } else {
    payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: recipient,
      type: 'text',
      text: {
        preview_url: false,
        body: formattedBody,
      },
    };
  }

  return postJsonWithRetry_(
    url,
    payload,
    'WhatsApp',
    config.retryMaxAttempts,
    config.retryBaseDelayMs,
    { Authorization: `Bearer ${config.whatsappAccessToken}` }
  );
}

/**
 * Executes an HTTP POST request with JSON body and exponential backoff retries
 * for HTTP 429 rate limits and 5xx transient server errors.
 *
 * @param {string} url Target webhook endpoint.
 * @param {Object} payload JSON-serializable request payload.
 * @param {string} platformName Friendly platform name for logging.
 * @param {number} maxAttempts Maximum number of attempts (>= 1).
 * @param {number} baseDelayMs Initial backoff delay in milliseconds.
 * @param {Object<string, string>} [extraHeaders={}] Optional additional HTTP headers.
 * @return {{ statusCode: number, body: string }} Successful response object.
 * @private
 */
function postJsonWithRetry_(
  url,
  payload,
  platformName,
  maxAttempts,
  baseDelayMs,
  extraHeaders = {}
) {
  const attempts = Math.max(1, maxAttempts || 3);
  const initialDelay = Math.max(250, baseDelayMs || 1000);
  const options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  };
  if (extraHeaders && Object.keys(extraHeaders).length > 0) {
    options.headers = extraHeaders;
  }

  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = UrlFetchApp.fetch(url, options);
      const statusCode = response.getResponseCode();
      const body = response.getContentText() || '';

      if (statusCode >= 200 && statusCode < 300) {
        return { statusCode, body };
      }

      const isRetryable = statusCode === 429 || (statusCode >= 500 && statusCode < 600);
      const sanitizedBody = truncateText_(body.replace(/\s+/g, ' ').trim(), 300);
      const err = new Error(
        `${platformName} HTTP ${statusCode}${sanitizedBody ? `: ${sanitizedBody}` : ''}`
      );
      err.statusCode = statusCode;
      lastError = err;

      if (!isRetryable || attempt === attempts) {
        throw err;
      }

      const delayMs = computeRetryDelayMs_(response, attempt, initialDelay);
      console.warn(
        `[Notifiers] ${platformName} returned HTTP ${statusCode} (attempt ${attempt}/${attempts}). Retrying in ${delayMs}ms.`
      );
      Utilities.sleep(delayMs);
    } catch (err) {
      if (err && typeof err.statusCode === 'number') {
        throw err;
      }
      lastError = err;
      if (attempt === attempts) {
        throw new Error(
          `${platformName} network error after ${attempts} attempts: ${sanitizeErrorMessage_(err)}`
        );
      }
      const delayMs = initialDelay * Math.pow(2, attempt - 1);
      console.warn(
        `[Notifiers] ${platformName} request error (attempt ${attempt}/${attempts}): ${sanitizeErrorMessage_(
          err
        )}. Retrying in ${delayMs}ms.`
      );
      Utilities.sleep(delayMs);
    }
  }

  throw lastError || new Error(`${platformName} webhook failed after ${attempts} attempts.`);
}

/**
 * Calculates retry wait time using Retry-After headers or Discord JSON retry_after when present.
 *
 * @param {GoogleAppsScript.URL_Fetch.HTTPResponse} response HTTP response object.
 * @param {number} attempt Current 1-based attempt number.
 * @param {number} baseDelayMs Base delay in milliseconds.
 * @return {number} Clamped sleep duration in milliseconds.
 * @private
 */
function computeRetryDelayMs_(response, attempt, baseDelayMs) {
  const headers = response.getAllHeaders() || {};
  const retryHeaderKey = Object.keys(headers).find((k) => k.toLowerCase() === 'retry-after');
  let delayMs = baseDelayMs * Math.pow(2, attempt - 1);

  if (retryHeaderKey) {
    const headerVal = parseFloat(String(headers[retryHeaderKey]));
    if (Number.isFinite(headerVal) && headerVal > 0) {
      delayMs = Math.ceil(headerVal * 1000);
    }
  } else {
    try {
      const parsed = JSON.parse(response.getContentText() || '{}');
      const retrySeconds = parsed.retry_after || (parsed.parameters && parsed.parameters.retry_after);
      if (typeof retrySeconds === 'number' && retrySeconds > 0) {
        delayMs = Math.ceil(retrySeconds * 1000);
      }
    } catch (e) {
      // Ignore non-JSON error responses and fall back to exponential backoff.
    }
  }

  // Cap sleep to 30 seconds to stay well within Apps Script execution time limits.
  return Math.min(Math.max(delayMs, 250), 30000);
}

/**
 * Normalizes notification fields into non-empty string pairs.
 *
 * @param {Array<{ name: string, value: *, inline?: boolean }>} fields Raw field list.
 * @return {Array<{ name: string, value: string, inline: boolean }>} Sanitized field array.
 * @private
 */
function normalizeFields_(fields) {
  if (!Array.isArray(fields)) {
    return [];
  }

  return fields
    .filter((field) => field && field.name !== undefined && field.name !== null)
    .map((field) => {
      const name = String(field.name).trim() || 'Field';
      const rawValue =
        field.value === undefined || field.value === null || String(field.value).trim() === ''
          ? '—'
          : String(field.value).trim();
      return {
        name,
        value: rawValue,
        inline: Boolean(field.inline),
      };
    });
}

/**
 * Normalizes optional notification metadata and supplies a default ISO timestamp.
 *
 * @param {Object} metadata Raw metadata object.
 * @return {Object} Normalized metadata object.
 * @private
 */
function normalizeMetadata_(metadata) {
  const meta = metadata && typeof metadata === 'object' ? { ...metadata } : {};
  if (!meta.timestamp) {
    meta.timestamp = new Date().toISOString();
  }
  return meta;
}

/**
 * Escapes HTML special characters for Telegram HTML parse mode.
 *
 * @param {string} text Input string.
 * @return {string} HTML-escaped string.
 * @private
 */
function escapeHtml_(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Escapes Slack mrkdwn control characters (`&`, `<`, `>`).
 *
 * @param {string} text Input string.
 * @return {string} Escaped string safe for Slack mrkdwn blocks.
 * @private
 */
function escapeSlackMrkdwn_(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Truncates text to a maximum length, appending an ellipsis if shortened.
 *
 * @param {string} text Text to truncate.
 * @param {number} maxLength Maximum allowed character length.
 * @return {string} Truncated text.
 * @private
 */
function truncateText_(text, maxLength) {
  const str = String(text || '');
  if (str.length <= maxLength) {
    return str;
  }
  return `${str.slice(0, Math.max(0, maxLength - 1))}…`;
}

/**
 * Strips sensitive Telegram bot tokens from error messages before logging.
 *
 * @param {*} err Error object or message.
 * @return {string} Redacted error message.
 * @private
 */
function sanitizeErrorMessage_(err) {
  const raw = err && err.message ? err.message : String(err);
  return raw.replace(/\/bot[^/\s]+/gi, '/bot[REDACTED]');
}
