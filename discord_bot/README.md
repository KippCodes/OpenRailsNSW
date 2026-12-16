# OpenRailsNSW Discord pull bot

Watches the `run-pull` channel, reads forwarded posts and pasted text, and asks
the OpenRailsNSW server to summarise, rate and publish each item to the website
banner.

## What it reads

- forwarded messages (`message_snapshots`)
- embeds (title, description, fields, author, image)
- image attachments
- plain pasted text
- the referenced message when someone replies to a post

## What it does

1. Combines the post into plain text.
2. Sends it to `POST /api/events/ingest` on `127.0.0.1:5000`.
3. The server's AI chain writes a title, banner and summary, then the fleet
   taxonomy attaches a stable interest score such as `V set · 8/10`.
4. The event is published immediately and appears in the website ticker.
5. The bot reacts ✅ and replies with a one-line summary.

Duplicates are skipped by Discord message id and by a content hash.

## Setup

```bash
cd /home/txpc/OpenRailsNSW/discord_bot
python3 -m venv venv
venv/bin/pip install -r requirements.txt
cp .env.example .env
nano .env   # token, channel id, admin token
```

Enable **Message Content Intent** for the bot in the Discord Developer Portal,
then invite it with `bot` + `applications.commands` scopes and read access to
`run-pull`.

## Run

```bash
venv/bin/python bot.py
```

On the server it runs as `openrailsdiscord.service`:

```bash
sudo systemctl enable --now openrailsdiscord
sudo journalctl -u openrailsdiscord -f
```

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `DISCORD_BOT_TOKEN` | required | Bot token |
| `DISCORD_CHANNEL_ID` | — | Target channel id (wins over the name) |
| `DISCORD_CHANNEL_NAME` | `run-pull` | Target channel name when no id is set |
| `OPENRAILS_URL` | `http://127.0.0.1:5000` | Website base URL |
| `OPENRAILS_ADMIN_TOKEN` | required | Same as `EVENTS_ADMIN_TOKEN` |
| `OPENRAILS_PUBLIC_URL` | `OPENRAILS_URL` | Public website link |
| `DISCORD_REPLY` | `1` | Post a confirmation reply |
| `DISCORD_ALLOW_BOTS` | `0` | Also read messages from other bots |

The admin endpoint is loopback-only, so run the bot on the same server as the
Flask app. Never commit `.env`.
