# Alfred

A private AI assistant that lives in your **WhatsApp** and **Telegram** and runs entirely on
your own computer.

Add Alfred to your office group. When someone posts the day's UPI payments, as a list or as
screenshots, say *"Alfred, add these to the payments sheet"* and they land in your Excel file.
Later ask *"Alfred, how much did we pay Sita Traders this month?"* and you get the exact figure.

- **Fully local.** The AI model runs on your computer through [Ollama](https://ollama.com).
  Your messages, screenshots and spreadsheets never go to OpenAI, Anthropic, Google or us.
- **Only one folder.** Alfred can read and write files only in the folder you pick.
- **No setup files.** Everything is done from a page in your browser.

## Install

1. Install **Ollama** from [ollama.com/download](https://ollama.com/download) and open it once.
2. **Mac:** double-click **`Start Alfred.command`**. If macOS blocks it, right-click → Open.
   **Windows / Linux:** install [Node.js](https://nodejs.org), then in this folder run
   `npm install` and `npm start`.
3. Your browser opens the Alfred dashboard. Then:
   - **Brain:** download a model. With 16 GB of RAM, pick `llama3.1:8b`; with 8 GB, pick
     `qwen2.5:3b`. Also download `qwen2.5vl` if you want Alfred to read screenshots.
   - **Folder:** pick where your sheets live. The default is `Alfred` in your home folder.
   - **WhatsApp:** choose a spare number (recommended) or your own, click *Connect*, and scan
     the QR code from WhatsApp → Settings → Linked devices.
   - **Telegram:** create a bot with @BotFather, paste the token, then send the pairing code to your bot.
   - **Try it:** chat with Alfred right in the dashboard.

Keep the window open while you use Alfred. Closing it stops Alfred.

## Using it

| Where | How |
| --- | --- |
| WhatsApp, spare number | Allowed people message it like a contact. |
| WhatsApp, your own number | Use the *Message yourself* chat. Elsewhere, start messages with "Alfred". |
| Telegram | Message your bot. |
| Groups | Add Alfred, then **you** send `alfred join` there. People start messages with "Alfred". `alfred leave` turns it off. |

In groups Alfred stays silent until someone calls it by name, @mentions it or replies to it.
It does read the recent messages before that, so *"Alfred, add the payments above"* works.

Things to try:
- *"Paid ₹4,500 to Ramesh Kumar today, UPI ref 334455667788. Add it."*
- A payment screenshot with the caption *"Alfred add this"*
- *"Alfred, total paid this month, and to whom the most?"*
- *"Remember that supplier payments go in Suppliers.xlsx"*
- *"reset"* clears a chat's memory

## How it stays reliable on a small local model

Local models are smaller than cloud ones, so Alfred doesn't rely on the model's arithmetic or its word:

- Totals and "who got the most" are computed by code (the `calculate` tool), never by the model.
- When rows are added, the confirmed amount comes from what was actually written.
- If the model claims it saved something but never wrote anything, Alfred tells the person it failed.
- Reference, UTR, phone and account numbers are stored as text so Excel doesn't mangle them.
- The dashboard's **What Alfred did** list shows every file change: who asked, in which chat, and what changed.

## Where things are stored

`data/` in this folder holds settings, chat memory, the activity log and the WhatsApp link.
Delete it to reset Alfred. Your sheets live in the folder you picked. Keep the dashboard
link private, because anyone with it can change your settings.

## Running it on a server (Docker)

Alfred and Ollama can run together on any Linux server or VPS, so Alfred stays online without
your laptop. Everything still stays on a machine you control.

```
cp .env.example .env          # pick MODEL, and DOMAIN for HTTPS
docker compose up -d          # first start downloads the model, so give it a few minutes
docker compose logs alfred    # prints the dashboard link with its token
```

- **On the web, with HTTPS:** point your domain's DNS at the server, set `DOMAIN` in `.env`, then
  run `docker compose --profile https up -d`. Caddy gets a certificate and serves the dashboard at
  `https://<your domain>`. Ports 80 and 443 must be open.
- **Without a domain:** the dashboard listens on `127.0.0.1:4747` on the server only. Reach it
  with `ssh -L 4747:localhost:4747 <server>`. Setting `ALFRED_BIND=0.0.0.0` publishes it over
  plain HTTP, which isn't recommended because the dashboard token would travel unencrypted.
- **Sheets** live in `./workspace` next to `docker-compose.yml`. Settings, chats and the WhatsApp
  link are in the `alfred-data` volume, and models are in the `ollama` volume.
- **Models:** with 8 GB of RAM and no GPU, use `qwen2.5:3b`. With 16 GB or more, `llama3.1:8b` is
  more reliable. You can download others from the dashboard later. For an NVIDIA GPU, uncomment the
  `deploy` block in `docker-compose.yml`.
- Ollama is never exposed outside Docker's internal network, because it has no login of its own.
- `GET /healthz` reports whether Alfred is up and can reach Ollama. It needs no token.
- **Update:** `git pull && docker compose up -d --build`.

## Running it all the time (optional)

```
npm i -g pm2 && pm2 start src/main.js --name alfred && pm2 save && pm2 startup
```
