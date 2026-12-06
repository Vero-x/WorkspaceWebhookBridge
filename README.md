# WorkspaceWebhookBridge

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](https://opensource.org/licenses/MIT)
[![Platform: Google Apps Script](https://img.shields.io/badge/Platform-Google%20Apps%20Script-4285F4?logo=google&logoColor=white)](https://developers.google.com/apps-script)
[![Runtime: V8](https://img.shields.io/badge/Runtime-V8-brightgreen.svg)](https://developers.google.com/apps-script/guides/v8-runtime)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-blue.svg)](CONTRIBUTING.md)

**WorkspaceWebhookBridge** is a lightweight, zero-dependency, serverless Google Apps Script utility that monitors events in **Google Workspace** (Google Sheets row additions, Google Form submissions, and filtered Gmail threads) and dispatches formatted real-time notifications to **Telegram**, **Discord**, **Slack**, and **WhatsApp (Meta Cloud API)**.

---

## Why WorkspaceWebhookBridge?

Connecting Google Workspace events to team messaging apps usually requires paying for third-party automation tools (such as Zapier or Make) or hosting custom webhook servers. **WorkspaceWebhookBridge** eliminates external infrastructure and subscription costs by running natively inside Google's cloud:

- **Zero Infrastructure & Free:** Runs entirely on Google Apps Script with no external servers or databases required.
- **Multi-Platform Broadcasting:** Dispatch alerts simultaneously to Telegram, Discord, Slack, and WhatsApp from a single unified payload.
- **Rich Native Formatting:** Automatically formats messages using **Telegram HTML**, **Discord Embeds**, **Slack Block Kit**, and **WhatsApp Cloud API** text or template messages.
- **Built-in Reliability:** Includes exponential retry handling for rate limits (`HTTP 429`) and graceful isolation so a failure on one platform never blocks the others.
- **Duplicate Alert Prevention:** Tracks processed Gmail thread IDs via `PropertiesService` and `CacheService` to ensure alerts are never sent twice.
- **Secure Secret Management:** Stores all tokens and webhook URLs inside Google's encrypted `Script Properties`—never hardcoded in source files.

---

## Architecture

```mermaid
flowchart LR
    subgraph Google Workspace
        A[Google Forms / Sheets] -->|onFormSubmit / onSheetChange| C(Event Parsers)
        B[Gmail Inbox] -->|Time-Driven Trigger| C
    end

    C -->|Normalized Payload| D{broadcastNotification}

    subgraph Webhook Destinations
        D -->|HTML Parse Mode| E[Telegram Bot API]
        D -->|Rich Embeds| F[Discord Webhook]
        D -->|Block Kit| G[Slack Webhook]
        D -->|Graph API v21.0| H[WhatsApp Cloud API]
    end
```

---

## Repository Structure

```text
WorkspaceWebhookBridge/
├── src/
│   ├── Config.gs          # Script Properties management, setupProperties(), & testNotification()
│   ├── Notifiers.gs       # Telegram, Discord, Slack, & WhatsApp dispatchers with retry logic
│   ├── SheetWatcher.gs    # Handlers for Google Form submissions and Sheet row additions
│   ├── GmailWatcher.gs    # Polling watcher for filtered Gmail threads with deduplication
│   ├── Triggers.gs        # One-click programmatic trigger installer & cleanup helpers
│   └── appsscript.json    # V8 runtime manifest & minimal required OAuth scopes
├── CONTRIBUTING.md        # Contribution guidelines
├── LICENSE                # MIT License
└── README.md              # Documentation
```

---

## Quick Start

### Option 1: Deploy via `clasp` CLI (Recommended)

1. **Enable the Google Apps Script API** in your account settings: [script.google.com/home/usersettings](https://script.google.com/home/usersettings).
2. **Clone this repository and install `clasp`:**
   ```bash
   git clone https://github.com/Vero-x/WorkspaceWebhookBridge.git
   cd WorkspaceWebhookBridge
   npm install -g @google/clasp
   clasp login
   ```
3. **Create and push the project to Google Apps Script:**
   ```bash
   clasp create --title "WorkspaceWebhookBridge" --type standalone --rootDir ./src
   clasp push
   clasp open
   ```

### Option 2: Manual Setup

1. Open [script.google.com](https://script.google.com) and click **New project**.
2. Copy each `.gs` file from the `src/` folder into the Apps Script editor with matching filenames.
3. In **Project Settings**, enable **Show "appsscript.json" manifest file in editor** and paste the contents of `src/appsscript.json`.

---

## Configuration

All credentials are stored securely in **Project Settings → Script Properties**. You can either add them manually or run `setupProperties()` once from `Config.gs` to generate placeholder keys.

| Property Key | Required | Description | Example Value |
| :--- | :---: | :--- | :--- |
| `ENABLED_PLATFORMS` | **Yes** | Comma-separated list of active destinations (`telegram`, `discord`, `slack`, `whatsapp`) | `telegram,discord,slack,whatsapp` |
| `TELEGRAM_BOT_TOKEN` | Optional | Bot token from [@BotFather](https://t.me/BotFather) | `123456789:ABCdefGHIjklMNOpqr` |
| `TELEGRAM_CHAT_ID` | Optional | Target user, group, or channel ID | `-1001234567890` |
| `DISCORD_WEBHOOK_URL` | Optional | Channel webhook URL from Discord Integrations | `https://discord.com/api/webhooks/...` |
| `SLACK_WEBHOOK_URL` | Optional | Incoming Webhook URL from Slack App settings | `https://hooks.slack.com/services/...` |
| `WHATSAPP_ACCESS_TOKEN` | Optional | Meta Graph API Bearer token (temporary or permanent System User token) | `EAAGm0PX4ZCpsBA...` |
| `WHATSAPP_PHONE_NUMBER_ID` | Optional | Numeric Phone Number ID from WhatsApp API Setup | `109876543210123` |
| `WHATSAPP_RECIPIENT_PHONE` | Optional | Recipient phone number with country code (digits only, no `+`) | `15551234567` |
| `WHATSAPP_TEMPLATE_NAME` | Optional | Approved template name (e.g., `hello_world` or custom alert template). Leave blank for free-form text inside a 24h window | `hello_world` |
| `GMAIL_SEARCH_QUERY` | Optional | Gmail search filter for email alerts | `is:unread label:alerts` |

---

## WhatsApp Cloud API Setup (Meta Developers)

Follow these steps to connect **WorkspaceWebhookBridge** to the official Meta WhatsApp Cloud API (free developer tier available):

1. **Create a Meta Business App and Add WhatsApp**
   - Go to [Meta for Developers](https://developers.facebook.com) and sign in with your Facebook/Meta account.
   - Click **My Apps → Create App**.
   - Select **Other** (or **Business** depending on the wizard), choose the **Business** app type, enter an app name (e.g., `WorkspaceWebhookBridge`), link a Business Portfolio (or create one), and click **Create App**.
   - On the **Add products to your app** screen, locate **WhatsApp** and click **Set up**.

2. **Copy Your Phone Number ID and Temporary Access Token**
   - In the left sidebar of your app dashboard, navigate to **WhatsApp → API Setup**.
   - Under **Send and receive messages**:
     - Copy the **Phone number ID** (a numeric ID, *not* the formatted phone number itself) — this becomes `WHATSAPP_PHONE_NUMBER_ID`.
     - Copy the **Temporary access token** shown at the top — this works immediately for 24 hours of testing (`WHATSAPP_ACCESS_TOKEN`).

3. **Add and Verify Your Recipient Phone Number**
   - On the same **WhatsApp → API Setup** page, click the **To** dropdown (`Manage phone number list`) and select **Add phone number**.
   - Enter the destination WhatsApp number (including country code) that will receive alerts, then confirm the 5-digit verification code sent to that phone on WhatsApp.
   - Note the verified number using digits only with country code (e.g., `15551234567`, without `+` or spaces) — this becomes `WHATSAPP_RECIPIENT_PHONE`.
   - *(Tip for initial testing)*: Click **Send message** once in the Meta dashboard to deliver the default `hello_world` template, or set `WHATSAPP_TEMPLATE_NAME` to `hello_world` when running your first `testNotification()`. For full formatted alerts outside a 24-hour reply window, create a 2-variable Utility template in **WhatsApp Manager → Message Templates** (with `{{1}}` for title and `{{2}}` for summary) and put its name in `WHATSAPP_TEMPLATE_NAME`, or reply to the test number once to open a 24-hour window and leave `WHATSAPP_TEMPLATE_NAME` blank for free-form text alerts.

4. **Generate a Permanent System User Token (Production)**
   - Temporary tokens expire after **24 hours**. For continuous automation, generate a non-expiring token:
   - Open [Meta Business Settings](https://business.facebook.com/settings) and select your Business Portfolio.
   - Go to **Users → System Users**, click **Add**, name the user (e.g., `WebhookBridge Bot`), and assign the **Admin** role.
   - Click **Assign Assets → Apps**, select your `WorkspaceWebhookBridge` app, enable **Full control** (`Manage app`), and save.
   - Click **Generate New Token**, choose your app, set token expiration to **Never** (if available), and check these permissions:
     - `whatsapp_business_messaging`
     - `whatsapp_business_management`
   - Click **Generate Token** and copy the token immediately.

5. **Configure Google Apps Script Properties**
   - Open your Apps Script project → **Project Settings → Script Properties** (run `setupProperties()` first if the keys don't exist yet).
   - Set:
     - `WHATSAPP_ACCESS_TOKEN` = your permanent System User token (or temporary token for testing)
     - `WHATSAPP_PHONE_NUMBER_ID` = your numeric Phone Number ID
     - `WHATSAPP_RECIPIENT_PHONE` = recipient digits with country code (e.g., `15551234567`)
     - `WHATSAPP_TEMPLATE_NAME` = `hello_world` (for initial test), your custom approved template name, or empty for free-form text
     - `ENABLED_PLATFORMS` = add `whatsapp` (e.g., `telegram,discord,slack,whatsapp` or just `whatsapp`)
   - Save properties and run `testNotification()` from `Config.gs` to confirm delivery on WhatsApp.

---

## Activation & Testing

1. **Verify Webhook Delivery:**
   - Open `Config.gs` in the Apps Script editor.
   - Select `testNotification` from the function dropdown and click **Run**.
   - Grant the requested OAuth permissions when prompted and verify that test alerts arrive in your configured channels.

2. **Install Automated Triggers:**
   - Open `Triggers.gs`.
   - Run `installTriggers()` to automatically schedule the Gmail polling trigger (and attach Sheet triggers if bound to a spreadsheet).
   - To stop all background jobs at any time, run `removeAllTriggers()`.

---

## Security & OAuth Scopes

`appsscript.json` requests only the minimum scopes required for operation:
- `https://www.googleapis.com/auth/spreadsheets.currentonly` — Read newly added rows in bound spreadsheets.
- `https://www.googleapis.com/auth/gmail.modify` — Query matching threads and apply processed labels.
- `https://www.googleapis.com/auth/script.external_request` — Dispatch HTTP POST requests to webhook endpoints.
- `https://www.googleapis.com/auth/script.scriptapp` — Manage time-driven and event-driven triggers.

---

## Contributing

Contributions, bug reports, and feature requests are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) before submitting a Pull Request.

## License

Distributed under the **MIT License**. See [LICENSE](LICENSE) for more information.