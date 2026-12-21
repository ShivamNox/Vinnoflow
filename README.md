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
npm install && npm start
```

Then open **http://localhost:3000** and create your account with an email and password. MongoDB is optional during account creation.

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

## 🎯 Using Cloud Storage

| Action | How |
|---|---|
| Upload file | Open folder → **Upload Files** button |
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

Vinnoflow works on any Node.js host:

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
