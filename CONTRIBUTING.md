# Contributing to WorkspaceWebhookBridge

Thank you for considering contributing to **WorkspaceWebhookBridge**! Contributions—from bug reports and documentation fixes to new webhook adapters—are warmly welcomed.

## Project Philosophy

- **Zero External Dependencies**: All code must run natively inside the Google Apps Script V8 runtime (`UrlFetchApp`, `PropertiesService`, `CacheService`, `LockService`, `SpreadsheetApp`, `GmailApp`, `ScriptApp`).
- **Minimal OAuth Scopes**: Never add unnecessary scopes to `appsscript.json`. Keep permissions strictly scoped to what the feature requires.
- **Graceful Degradation**: A single webhook provider failure must never prevent other configured providers from receiving alerts.
- **No Hardcoded Secrets**: All tokens, chat IDs, webhook URLs, and queries must come from `PropertiesService.getScriptProperties()`.

## Development Setup

1. Fork this repository and clone your fork locally.
2. Install [`@google/clasp`](https://github.com/google/clasp) if you want to push changes from your local editor:
   ```bash
   npm install -g @google/clasp
   clasp login
   ```
3. Create a test Google Spreadsheet and open **Extensions > Apps Script**, or create a bound script via `clasp create --type sheets --title "WorkspaceWebhookBridge Dev"`.
4. Copy or symlink `appsscript.json` alongside `src/*.gs` when deploying with `clasp` (or configure `rootDir` accordingly).

## Coding Standards

- Target **ES6+ (Google Apps Script V8 runtime)**.
- Add clear **JSDoc** comments to all public and private functions.
- Suffix internal helper functions with a trailing underscore (`helperName_`) so they stay hidden from the Apps Script editor's manual **Run** dropdown.
- Guard trigger handlers (`onFormSubmit`, `onSheetChange`, `checkNewEmails`) with `LockService.getScriptLock()` where duplicate execution is possible.
- Never log raw webhook secrets or Telegram bot tokens. Use `sanitizeErrorMessage_()` when logging network errors.

## Adding a New Webhook Platform

1. Add any required Script Property keys and default placeholders in `src/Config.gs` (`DEFAULT_SCRIPT_PROPERTIES_`, `getConfig()`, `validateConfig()`).
2. Implement `sendTo<Platform>(title, message, fields, metadata, configOverride)` in `src/Notifiers.gs` using `postJsonWithRetry_()`.
3. Register the platform key inside `broadcastNotification()` in `src/Notifiers.gs`.
4. Document the new Script Properties and an example payload in `README.md`.

## Pull Request Process

1. Create a feature branch from `main`:
   ```bash
   git checkout -b feat/your-feature-name
   ```
2. Verify your changes in a live Apps Script project:
   - Run `setupProperties()` and `validateConfig()`.
   - Run `testNotification()` and confirm formatting on all affected platforms.
   - Test `installTriggers()`, `checkNewEmails()`, and Sheet triggers if modified.
3. Keep pull requests focused and include a concise summary of what changed and how it was tested.
