<div align="center">

# 🌊 Vinnoflow

**Your all-in-one self-hosted automation platform.**

Bots · Cloud Storage · Automation · Scrapers · AI Agents — all in one dashboard.

[![Version](https://img.shields.io/badge/version-1.0.0-blue.svg)](https://github.com/shivamnox/Vinnoflow)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)
[![Stars](https://img.shields.io/github/stars/shivamnox/Vinnoflow?style=social)](https://github.com/shivamnox/Vinnoflow)

</div>

---

## 🎯 What is Vinnoflow?

**Vinnoflow** is a modular, self-hosted platform designed to be the **command center for builders**.

Instead of juggling 10 different tools — a cloud service, a bot host, a scraper runner, an automation platform — Vinnoflow brings them all under **one beautiful dashboard**.

> **Zero config files. Everything set up from your browser.**

---

## 🧩 Modules

Vinnoflow is built as a **modular platform**. Each module is independent — enable only what you need.

| Module | Status | Description |
|---|---|---|
| ☁️ **Cloud Storage** | ✅ **Live (v1)** | Telegram-powered unlimited storage with web UI |
| 🗓️ **Event Scheduler** | ✅ **Live** | One-time event reminders with optional Telegram voice calls |
| 🤖 **Bot Templates** | 🚧 Coming Soon | Deploy pre-built Telegram bots in one click |
| ⚡ **Automation Flows** | 🚧 Coming Soon | Visual workflow builder (like Zapier / n8n) |
| 🕷️ **Web Scrapers** | 🗓️ Planned | Scheduled scrapers with data export |
| 🧠 **AI Agents** | 🗓️ Planned | Chat agents, task agents, autonomous bots |
| 🔐 **Credential Vault** | 🗓️ Planned | Secure storage for API keys and secrets |

---

## ✨ Current Release — v1.0 (Cloud Storage)

The first module of Vinnoflow lets you turn Telegram into your **personal cloud drive**.

### Features
- 🌐 Clean, mobile-friendly dashboard
- ☁️ **Unlimited free storage** via Telegram
- 📤 Upload files up to **2 GB** with live progress
- 🎥 In-browser **video streaming** with seek
- 🔗 **Public share links** — no login required to view
- 📁 Nested folders, rename, move, delete
- 📲 Sign in to Telegram with your phone number, login code, and optional 2-step password
- 🔁 Import files from chats into Vinnoflow folders
- 🔒 Secure login (bcrypt hashed passwords, session auth)
- ⚙️ **Zero config files** — full setup through browser wizard

---

## 🚀 Quick Start

```bash
git clone https://github.com/shivamnox/Vinnoflow.git
cd Vinnoflow
npm run build && npm start
```

The build installs the Node dependencies and prepares the Python voice runtime (Python 3.10+ required). Then open **http://localhost:3000** and create your account with an email and password. MongoDB is optional during account creation.

---

## 📝 Setup

1. Create your account using an email address and password (minimum 8 characters).
2. Start using features. Until MongoDB is connected, account and feature data are stored locally in `backend/data/`.
3. To use MongoDB, open **Database** in the sidebar and add your MongoDB URI. Local feature data is migrated when the connection succeeds.

Keep `backend/data/` and make regular backups while using local storage. Do not delete it until MongoDB migration has completed successfully.

---

## ☁️ Enable Cloud Storage Module

Open **Cloud Storage → Connect Telegram**, enter your phone number, and verify the code Telegram sends. If 2-step verification is enabled, enter its password. Vinnoflow creates and archives a private **Vinnoflow** channel for file storage automatically. No bot token, channel ID, or Telegram API credentials are needed from the user.

For self-hosted installs, the server operator must configure Telegram's application credentials (`API_ID` and `API_HASH`) in the backend environment. Telegram requires these internally to create a user session; they are not entered by each user.

---

## 🗓️ Event Scheduler

Open **Scheduler** to create one-time events in a responsive month calendar using your local time zone. Select a date to review its events; past events can also be edited or deleted. Set one global Telegram alert recipient in Scheduler; if `OWNER_ID` is missing from the server environment, the page asks for it once and saves it to `.env`. Every scheduled and test alert uses that same recipient. Enabling **Telegram voice call** sends “It is time for [event name]” as a Telegram text message first, then calls the global recipient and speaks the same phrase. If voice setup fails, a successfully sent text remains a completed text-only alert. Test attempts are limited to one per minute and cannot interrupt a scheduled alert.

Voice calls require a connected **personal Telegram user account** and a different Telegram user than the calling account; bot accounts and self-calls are unsupported. Use a numeric Telegram user ID or a phone number already saved in the connected account’s contacts. The recipient must be able to receive Telegram calls and answer to hear the reminder. Natural speech is generated using the open-source `edge-tts` client and Microsoft's online neural TTS service, then streamed through the local PyTgCalls sidecar using the bundled ffmpeg/ffprobe binaries. Internet access is required, and the exact reminder phrase (including the event name) is sent to Microsoft to synthesize speech; no API key is needed.

The build creates a local Python 3.10+ virtual environment and installs the sidecar/TTS requirements; `npm start` then uses it automatically. If you already manage a Python environment, set `PYTGCALLS_PYTHON` to its executable and install `backend/features/scheduler/voice-sidecar/requirements.txt` there. The backend uses Teleproto 1.228.5 (Telegram API layer 228), matching PyrogramMod's sidecar layer so Telegram responses decode consistently; it retains compatibility with the existing GramJS session format. The sidecar reuses the already connected Vinnoflow Telegram user login and the existing `API_ID` / `API_HASH`; no separate Telegram login, session string, or new API credentials are required. The GramJS authorization key is adapted in memory for PyTgCalls, and the connected account's recipient access hash is supplied to the sidecar for that call. The sidecar starts automatically when a voice call is attempted, listens only on localhost, and shuts down after call cleanup so it does not remain connected alongside the cloud client. If voice setup fails, the text message remains delivered and the event is recorded as text-only. Events more than two minutes late are marked missed instead of placing a late call. Use Node.js 22 LTS (`.nvmrc`).

---

## 🎯 Using Cloud Storage

| Action | How |
|---|---|
| Upload files or folders | Open folder → **Upload Files** → choose files and/or folders; nested folder paths are preserved |
| Import from a chat | Open folder → **Import from Telegram** → select a chat and file |
| Share file | 3-dot menu → **Share** → copy public link |
| Stream video | Just click any video |
| Organize | Right-click / 3-dot menu on any item |

Telegram chats that disable forwarding cannot be imported. Vinnoflow does not bypass those restrictions by downloading and re-uploading their media.

---

## 🗺️ Roadmap

### v1.0 — Cloud Storage ✅ (Current)
- Telegram-powered file storage
- Web dashboard, video streaming, share links
- Telegram user login and chat imports

### v1.1 — Bot Templates 🚧
- One-click deploy for popular Telegram bots
- Manage multiple bots from single dashboard
- Bot analytics and logs

### v1.2 — Automation Flows 🚧
- Visual workflow builder
- Connect apps and services
- Scheduled and event-driven triggers

### v2.0 — Full Platform 🗓️
- Web scrapers with scheduling
- AI agents and autonomous bots
- Credential vault for secure API storage
- Plugin system for community modules

Follow [releases](https://github.com/shivamnox/Vinnoflow/releases) to stay updated.

---

## 🌐 Deploy Online

Vinnoflow works on Node.js 22 LTS hosts:

- **Replit** — click Run
- **Railway** — free credits
- **Render** — free tier available
- **VPS** — use `pm2` for persistence

```bash
npm install -g pm2
pm2 start index.js --name vinnoflow
pm2 save && pm2 startup
```

---

## 🛠️ Tech Stack

- **Node.js + Express** — backend
- **MongoDB (Mongoose)** — database
- **GramJS (MTProto)** — Telegram large file transfers
- **node-telegram-bot-api** — bot commands
- **bcrypt** — password hashing
- **Plyr.js** — video player
- **Multer** — file upload handling

---

## ❓ Troubleshooting

| Problem | Fix |
|---|---|
| Uploads fail with "Cloud not connected" | Profile → **Reconnect Cloud** |
| Bot not saving channel files | Ensure bot is **admin** in that channel |
| Setup wizard reappears after restart | Check `.env` file permissions |
| Port already in use | Run `PORT=4000 npm start` |

---

## 🤝 Contributing

Vinnoflow is designed to be **modular and extensible**. Contributions are welcome for:

- New modules (bots, scrapers, agents)
- UI/UX improvements
- Bug fixes and documentation
- Deployment guides for new platforms

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

---

## 📄 License

MIT — free to use, modify, and share.

---

## ⭐ Support the Project

If Vinnoflow helped you, please **star the repo** ⭐  
Every star helps more builders discover the project.

---

<div align="center">

**Vinnoflow** — Built with ❤️ by [ShivamNox](https://github.com/ShivamNox)

Part of the **[Vinnoshiv](https://github.com/shivamnox)** product suite

*One dashboard. Every tool. Total control.*

</div>
