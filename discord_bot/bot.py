"""OpenRailsNSW Discord pull bot.

Watches one Discord channel (``run-pull`` by default), collects forwarded
messages, embeds, attachments and pasted text, then sends the combined post to
the OpenRailsNSW server. The server summarises it with AI and gives it a fleet
interest score before publishing it to the website banner.

The bot needs the Message Content intent and read access to the target channel.
"""

import asyncio
import hashlib
import html
import os
import re
import sys
import traceback
from datetime import datetime
from zoneinfo import ZoneInfo

import discord
import requests
from discord.ext import commands

TOKEN = os.environ.get("DISCORD_BOT_TOKEN", "").strip()
CHANNEL_ID = int(os.environ.get("DISCORD_CHANNEL_ID", "0") or 0)
CHANNEL_NAME = os.environ.get("DISCORD_CHANNEL_NAME", "run-pull").strip().lstrip("#")
OPENRAILS_URL = os.environ.get("OPENRAILS_URL", "http://127.0.0.1:5000").rstrip("/")
OPENRAILS_TOKEN = os.environ.get("OPENRAILS_ADMIN_TOKEN", "").strip()
REPLY = os.environ.get("DISCORD_REPLY", "1") not in ("0", "false", "no")
ALLOW_BOTS = os.environ.get("DISCORD_ALLOW_BOTS", "0") in ("1", "true", "yes")
WEB_URL = os.environ.get("OPENRAILS_PUBLIC_URL", OPENRAILS_URL).rstrip("/")
SYDNEY = ZoneInfo("Australia/Sydney")

if not TOKEN:
    raise SystemExit("DISCORD_BOT_TOKEN is not set.")
if not OPENRAILS_TOKEN:
    raise SystemExit("OPENRAILS_ADMIN_TOKEN is not set.")

SESSION = requests.Session()
SESSION.trust_env = False  # keep localhost calls away from any HTTP proxy

QUEUE = asyncio.Lock()
INTENT_WARNING_SHOWN = False


# ---------------------------------------------------------------------------
# Post extraction
# ---------------------------------------------------------------------------

def _clean(value):
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _embed_parts(embed):
    parts = []
    title = _clean(getattr(embed, "title", ""))
    description = _clean(getattr(embed, "description", ""))
    if title:
        parts.append(title)
    if description:
        parts.append(description)

    author = getattr(embed, "author", None)
    author_name = _clean(getattr(author, "name", "")) if author else ""
    if author_name and author_name.lower() not in " ".join(parts).lower():
        # Site names are noisy; only keep a byline if it looks like a person.
        if len(author_name) < 60:
            parts.append(author_name)

    for field in getattr(embed, "fields", []) or []:
        name = _clean(getattr(field, "name", ""))
        value = _clean(getattr(field, "value", ""))
        if name and value:
            parts.append(f"{name}: {value}")

    return parts, _embed_url(embed), _embed_image(embed)


def _embed_url(embed):
    for value in (
        getattr(embed, "url", None),
        getattr(getattr(embed, "author", None), "url", None),
    ):
        text = str(value or "").strip()
        if text.startswith(("http://", "https://")):
            return text
    return ""


def _embed_image(embed):
    for name in ("image", "thumbnail"):
        media = getattr(embed, name, None)
        url = str(getattr(media, "url", "") or "").strip()
        if url.startswith(("http://", "https://")):
            return url
    return ""


def _collect_source(source, texts, urls, images):
    content = _clean(getattr(source, "content", ""))
    if content:
        texts.append(content)

    for embed in getattr(source, "embeds", []) or []:
        parts, embed_url, image_url = _embed_parts(embed)
        if parts:
            texts.append("\n".join(parts))
        if embed_url:
            urls.append(embed_url)
        if image_url:
            images.append(image_url)

    for attachment in getattr(source, "attachments", []) or []:
        url = str(getattr(attachment, "url", "") or "").strip()
        content_type = str(getattr(attachment, "content_type", "") or "").lower()
        if not url.startswith(("http://", "https://")):
            continue
        if content_type.startswith("image/"):
            images.append(url)
        if not texts and content_type.startswith("text/"):
            texts.append(f"Attachment: {getattr(attachment, 'filename', 'file')}")


def _first_url(text):
    match = re.search(r"https?://\S+", text or "")
    return match.group(0).rstrip(").,;!?") if match else ""


def extract_post(message, referenced=None):
    texts, urls, images = [], [], []
    sources = []

    for snapshot in getattr(message, "message_snapshots", []) or []:
        sources.append(snapshot)
    sources.append(message)
    if referenced is not None:
        sources.append(referenced)

    for source in sources:
        _collect_source(source, texts, urls, images)

    # The same embed often appears both on the forward and the snapshot.
    unique_texts = []
    seen = set()
    for text in texts:
        key = _clean(text).lower()
        if key and key not in seen:
            seen.add(key)
            unique_texts.append(text)

    text = "\n\n".join(unique_texts).strip()
    url = urls[0] if urls else _first_url(text) or getattr(message, "jump_url", "")
    image_url = images[0] if images else None

    if not text and image_url:
        text = "Image shared in #" + getattr(message.channel, "name", "run-pull")
    if not text:
        return None

    title = ""
    for line in text.splitlines():
        line = _clean(line)
        if len(line) >= 8:
            title = line[:120]
            break

    return {
        "text": text[:8000],
        "title": title,
        "url": url,
        "image_url": image_url,
    }


def is_target(message):
    if message.guild is None:
        return False
    if CHANNEL_ID:
        return message.channel.id == CHANNEL_ID
    name = str(getattr(message.channel, "name", "") or "").lstrip("#").lower()
    return name == CHANNEL_NAME.lower()


# ---------------------------------------------------------------------------
# Server call
# ---------------------------------------------------------------------------

def ingest(payload):
    response = SESSION.post(
        OPENRAILS_URL + "/api/events/ingest",
        json=payload,
        headers={"X-Admin-Token": OPENRAILS_TOKEN},
        timeout=240,
    )
    try:
        data = response.json()
    except Exception:
        data = {}
    if response.status_code not in (200, 201):
        message = data.get("message") or f"HTTP {response.status_code}"
        raise RuntimeError(message)
    return data


def payload_for(message, post):
    digest = hashlib.sha256(
        _clean(post["text"]).lower().encode("utf-8", "ignore")
    ).hexdigest()[:16]
    return {
        "text": post["text"],
        "title": post["title"],
        "url": post["url"],
        "image_url": post["image_url"],
        "source": "Discord · #" + str(getattr(message.channel, "name", "run-pull")),
        "source_kind": "discord",
        "external_id": f"discord:{message.channel.id}:{message.id}:{digest}",
    }


def summary_line(event, duplicate=False):
    title = event.get("title") or "Rail event"
    fleet = event.get("fleet") or ""
    score = event.get("interest_score")
    label = event.get("interest_label") or ""
    bits = [f"**{title}**"]
    meta = []
    if fleet:
        meta.append(fleet)
    if score:
        meta.append(f"{score}/10" + (f" · {label}" if label else ""))
    if meta:
        bits.append(" · ".join(meta))
    bits.append("Already pulled." if duplicate else "Published to the website.")
    return "\n".join(bits)


# ---------------------------------------------------------------------------
# Discord client
# ---------------------------------------------------------------------------

intents = discord.Intents.default()
intents.guilds = True
intents.message_content = True
client = commands.Bot(command_prefix="!", intents=intents, help_command=None)


# ---------------------------------------------------------------------------
# Run details + active-run management
# ---------------------------------------------------------------------------

def _api(method, path, payload=None):
    response = SESSION.request(
        method,
        OPENRAILS_URL + path,
        json=payload,
        headers={"X-Admin-Token": OPENRAILS_TOKEN},
        timeout=45,
    )
    try:
        data = response.json()
    except Exception:
        data = {}
    if response.status_code not in (200, 201):
        raise RuntimeError(data.get("message") or f"HTTP {response.status_code}")
    return data


def _fmt(epoch, pattern="%a %d %b %H:%M"):
    if not epoch:
        return ""
    return datetime.fromtimestamp(int(epoch), SYDNEY).strftime(pattern)


def _when_text(run):
    date = run.get("date_text") or _fmt(run.get("starts_at"), "%a %d %b %Y")
    start = _fmt(run.get("starts_at"), "%H:%M") or run.get("time_text") or ""
    end = _fmt(run.get("ends_at"), "%H:%M")
    duration = run.get("duration_minutes")
    text = date or "Date to be confirmed"
    if start:
        text += f" · {start}"
    if end:
        text += f"–{end}"
    if duration:
        text += f" · {int(duration)} min"
    return text


def _rating_text(run):
    score = run.get("rating_effective") or run.get("rating")
    if not score:
        score = run.get("interest_score")
    if not score:
        return "Unrated"
    source = run.get("rating_source_effective") or run.get("rating_source")
    return f"{score}/10" + (" · auto" if source == "auto" else "")


def _state_text(run):
    phase = str(run.get("phase") or run.get("run_state") or "scheduled").lower()
    return {
        "scheduled": "Scheduled",
        "running": "Running now",
        "completed": "Completed",
        "cancelled": "Cancelled",
        "past": "Completed",
    }.get(phase, "Scheduled")


def _colour_for(score):
    score = int(score or 0)
    if score >= 8:
        return 0xD8F36A
    if score >= 6:
        return 0xE7B65A
    return 0x42A5F5


def event_embed(event, duplicate=False):
    score = event.get("interest_score") or event.get("rating_effective")
    embed = discord.Embed(
        title=event.get("title") or "Rail event",
        description=event.get("summary") or "",
        colour=_colour_for(score),
    )
    if event.get("fleet"):
        embed.add_field(name="Fleet", value=event["fleet"], inline=True)
    if score:
        embed.add_field(name="Interest", value=f"{score}/10", inline=True)
    embed.add_field(name="When", value=_when_text(event), inline=False)
    if event.get("location"):
        embed.add_field(name="Location", value=event["location"], inline=True)
    if event.get("source"):
        embed.add_field(name="Source", value=event["source"], inline=True)
    embed.set_footer(
        text="Already pulled · use the button to add or edit run details"
        if duplicate else
        "Published to OpenRailsNSW · add the run details below"
    )
    return embed


def run_embed(run):
    embed = discord.Embed(
        title=run.get("title") or "Rail run",
        description=run.get("summary") or "",
        colour=_colour_for(run.get("rating_effective") or run.get("interest_score")),
    )
    embed.add_field(name="State", value=_state_text(run), inline=True)
    embed.add_field(name="Rating", value=_rating_text(run), inline=True)
    if run.get("fleet"):
        embed.add_field(name="Fleet", value=run["fleet"], inline=True)
    embed.add_field(name="When", value=_when_text(run), inline=False)
    if run.get("location"):
        embed.add_field(name="Location", value=run["location"], inline=True)
    if run.get("cancelled_reason"):
        embed.add_field(name="Cancelled because", value=run["cancelled_reason"], inline=False)
    embed.set_footer(text="OpenRailsNSW run manager")
    return embed


def _choice_description(run):
    bits = [_state_text(run)]
    if run.get("starts_at"):
        bits.append(_fmt(run.get("starts_at"), "%d %b %H:%M"))
    else:
        bits.append("no date yet")
    if run.get("fleet"):
        bits.append(run["fleet"])
    return " · ".join(bits)[:100]


class RunDetailsModal(discord.ui.Modal):
    def __init__(self, event_id):
        super().__init__(title="Add run details")
        self.event_id = event_id
        self.date = discord.ui.TextInput(
            label="Date",
            placeholder="2026-12-20, tomorrow, or Saturday",
            max_length=40,
            required=True,
        )
        self.start = discord.ui.TextInput(
            label="Start time",
            placeholder="10:30 or 3:45pm",
            max_length=20,
            required=True,
        )
        self.duration = discord.ui.TextInput(
            label="Duration",
            placeholder="90m, 1h30 or 45",
            max_length=20,
            required=False,
        )
        self.end = discord.ui.TextInput(
            label="End time (optional)",
            placeholder="12:00",
            max_length=20,
            required=False,
        )
        self.rating = discord.ui.TextInput(
            label="Rating (1-10 or auto)",
            placeholder="auto uses the fleet score",
            max_length=10,
            required=False,
        )
        for item in (self.date, self.start, self.duration, self.end, self.rating):
            self.add_item(item)

    async def on_submit(self, interaction: discord.Interaction):
        await interaction.response.defer(ephemeral=True, thinking=True)
        payload = {
            "date": str(self.date.value),
            "start": str(self.start.value),
            "duration": str(self.duration.value or ""),
            "end": str(self.end.value or ""),
            "rating": str(self.rating.value or "auto"),
        }
        try:
            data = await asyncio.to_thread(
                _api, "POST", f"/api/events/{self.event_id}/details", payload
            )
            await interaction.followup.send(
                content="Run details saved.",
                embed=run_embed(data.get("run") or {}),
                ephemeral=True,
            )
        except Exception as exc:
            await interaction.followup.send(
                "⚠️ Could not save those details: " + html.escape(str(exc)[:300]),
                ephemeral=True,
            )


class DateModal(discord.ui.Modal):
    def __init__(self, run_id):
        super().__init__(title="Change run date")
        self.run_id = run_id
        self.date = discord.ui.TextInput(
            label="New date",
            placeholder="2026-12-20, tomorrow, or Saturday",
            max_length=40,
            required=True,
        )
        self.reason = discord.ui.TextInput(
            label="Reason",
            placeholder="Why is the date changing?",
            max_length=300,
            required=True,
        )
        self.add_item(self.date)
        self.add_item(self.reason)

    async def on_submit(self, interaction: discord.Interaction):
        await interaction.response.defer(ephemeral=True, thinking=True)
        try:
            data = await asyncio.to_thread(
                _api, "PATCH", f"/api/runs/{self.run_id}",
                {"date": str(self.date.value), "reason": str(self.reason.value)},
            )
            await interaction.followup.send(
                embed=run_embed(data.get("run") or {}), ephemeral=True
            )
        except Exception as exc:
            await interaction.followup.send(
                "⚠️ Could not change the date: " + html.escape(str(exc)[:300]),
                ephemeral=True,
            )


class InfoModal(discord.ui.Modal):
    def __init__(self, run):
        super().__init__(title="Edit run information")
        self.run_id = run.get("id")
        self.title_input = discord.ui.TextInput(
            label="Title", default=run.get("title") or "", max_length=120, required=True
        )
        self.summary_input = discord.ui.TextInput(
            label="Summary",
            default=run.get("summary") or "",
            style=discord.TextStyle.paragraph,
            max_length=600,
            required=True,
        )
        self.reason = discord.ui.TextInput(
            label="Reason", placeholder="Why is the information changing?",
            max_length=300, required=True
        )
        self.add_item(self.title_input)
        self.add_item(self.summary_input)
        self.add_item(self.reason)

    async def on_submit(self, interaction: discord.Interaction):
        await interaction.response.defer(ephemeral=True, thinking=True)
        try:
            data = await asyncio.to_thread(
                _api, "PATCH", f"/api/runs/{self.run_id}",
                {
                    "title": str(self.title_input.value),
                    "summary": str(self.summary_input.value),
                    "reason": str(self.reason.value),
                },
            )
            await interaction.followup.send(
                embed=run_embed(data.get("run") or {}), ephemeral=True
            )
        except Exception as exc:
            await interaction.followup.send(
                "⚠️ Could not save the information: " + html.escape(str(exc)[:300]),
                ephemeral=True,
            )


class EndModal(discord.ui.Modal):
    def __init__(self, run_id):
        super().__init__(title="End run")
        self.run_id = run_id
        self.end = discord.ui.TextInput(
            label="End time (optional)", placeholder="12:00", max_length=20, required=False
        )
        self.reason = discord.ui.TextInput(
            label="Reason", placeholder="How did it finish?", max_length=300, required=False
        )
        self.add_item(self.end)
        self.add_item(self.reason)

    async def on_submit(self, interaction: discord.Interaction):
        await interaction.response.defer(ephemeral=True, thinking=True)
        try:
            data = await asyncio.to_thread(
                _api, "POST", f"/api/runs/{self.run_id}/end",
                {"end": str(self.end.value or ""), "reason": str(self.reason.value or "")},
            )
            await interaction.followup.send(
                embed=run_embed(data.get("run") or {}), ephemeral=True
            )
        except Exception as exc:
            await interaction.followup.send(
                "⚠️ Could not end the run: " + html.escape(str(exc)[:300]),
                ephemeral=True,
            )


class CancelModal(discord.ui.Modal):
    def __init__(self, run_id):
        super().__init__(title="Cancel run")
        self.run_id = run_id
        self.reason = discord.ui.TextInput(
            label="Reason", placeholder="Why is it cancelled?",
            max_length=300, required=True
        )
        self.add_item(self.reason)

    async def on_submit(self, interaction: discord.Interaction):
        await interaction.response.defer(ephemeral=True, thinking=True)
        try:
            data = await asyncio.to_thread(
                _api, "POST", f"/api/runs/{self.run_id}/cancel",
                {"reason": str(self.reason.value)},
            )
            await interaction.followup.send(
                embed=run_embed(data.get("run") or {}), ephemeral=True
            )
        except Exception as exc:
            await interaction.followup.send(
                "⚠️ Could not cancel the run: " + html.escape(str(exc)[:300]),
                ephemeral=True,
            )


class ChangeDateButton(discord.ui.Button):
    def __init__(self, run_id):
        super().__init__(label="Change date", style=discord.ButtonStyle.primary, emoji="📅")
        self.run_id = run_id

    async def callback(self, interaction):
        await interaction.response.send_modal(DateModal(self.run_id))


class EditInfoButton(discord.ui.Button):
    def __init__(self, run):
        super().__init__(label="Edit info", style=discord.ButtonStyle.secondary, emoji="✏️")
        self.run = run

    async def callback(self, interaction):
        await interaction.response.send_modal(InfoModal(self.run))


class EndRunButton(discord.ui.Button):
    def __init__(self, run_id):
        super().__init__(label="End run", style=discord.ButtonStyle.success, emoji="⏹️")
        self.run_id = run_id

    async def callback(self, interaction):
        await interaction.response.send_modal(EndModal(self.run_id))


class CancelRunButton(discord.ui.Button):
    def __init__(self, run_id):
        super().__init__(label="Cancel run", style=discord.ButtonStyle.danger, emoji="🗑️")
        self.run_id = run_id

    async def callback(self, interaction):
        await interaction.response.send_modal(CancelModal(self.run_id))


class ReactivateButton(discord.ui.Button):
    def __init__(self, run_id):
        super().__init__(label="Reactivate", style=discord.ButtonStyle.primary, emoji="↩️")
        self.run_id = run_id

    async def callback(self, interaction):
        await interaction.response.defer(ephemeral=True, thinking=True)
        try:
            data = await asyncio.to_thread(
                _api, "POST", f"/api/runs/{self.run_id}/reactivate",
                {"reason": "Reactivated from Discord"},
            )
            await interaction.followup.send(
                embed=run_embed(data.get("run") or {}), ephemeral=True
            )
        except Exception as exc:
            await interaction.followup.send(
                "⚠️ Could not reactivate: " + html.escape(str(exc)[:300]),
                ephemeral=True,
            )


class RunManageView(discord.ui.View):
    def __init__(self, run):
        super().__init__(timeout=1800)
        self.run = run
        phase = str(run.get("phase") or run.get("run_state") or "").lower()
        self.add_item(ChangeDateButton(run.get("id")))
        self.add_item(EditInfoButton(run))
        if phase in ("cancelled", "completed", "past"):
            self.add_item(ReactivateButton(run.get("id")))
        else:
            self.add_item(EndRunButton(run.get("id")))
            self.add_item(CancelRunButton(run.get("id")))
        self.add_item(discord.ui.Button(
            label="Open events page", style=discord.ButtonStyle.link, url=WEB_URL + "/events"
        ))


class AddRunDetailsButton(discord.ui.Button):
    def __init__(self, event_id):
        super().__init__(label="Add run details", style=discord.ButtonStyle.primary, emoji="🕒")
        self.event_id = event_id

    async def callback(self, interaction):
        await interaction.response.send_modal(RunDetailsModal(self.event_id))


class AddRunDetailsView(discord.ui.View):
    def __init__(self, event_id):
        super().__init__(timeout=3600)
        self.add_item(AddRunDetailsButton(event_id))
        self.add_item(discord.ui.Button(
            label="Events page", style=discord.ButtonStyle.link, url=WEB_URL + "/events"
        ))


class RunSelect(discord.ui.Select):
    def __init__(self, runs):
        self.runs = {str(run.get("id")): run for run in runs}
        options = [
            discord.SelectOption(
                label=(run.get("title") or "Rail run")[:100],
                description=_choice_description(run),
                value=str(run.get("id")),
            )
            for run in runs[:25]
        ]
        super().__init__(placeholder="Choose an active run…", options=options)

    async def callback(self, interaction):
        run = self.runs.get(self.values[0])
        if not run:
            await interaction.response.send_message("That run is no longer available.", ephemeral=True)
            return
        await interaction.response.edit_message(embed=run_embed(run), view=RunManageView(run))


class RunsSelectView(discord.ui.View):
    def __init__(self, runs):
        super().__init__(timeout=900)
        self.add_item(RunSelect(runs))


@client.command(name="runs")
async def runs_command(ctx):
    """List active runs and open the management buttons."""
    try:
        data = await asyncio.to_thread(_api, "GET", "/api/runs?state=active")
    except Exception as exc:
        await ctx.reply("⚠️ Could not load runs: " + html.escape(str(exc)[:300]))
        return

    runs = data.get("runs") or []
    if not runs:
        await ctx.reply(
            "No active runs right now. Forward a run post and use **Add run details**."
        )
        return

    embed = discord.Embed(
        title="Active runs",
        description=f"{len(runs)} active run{'s' if len(runs) != 1 else ''}. Pick one to change its date, edit the info, end it or cancel it.",
        colour=0xD8F36A,
    )
    for run in runs[:10]:
        embed.add_field(
            name=(run.get("title") or "Rail run")[:100],
            value=f"{_state_text(run)} · {_when_text(run)}",
            inline=False,
        )
    if len(runs) > 10:
        embed.set_footer(text=f"Showing 10 of {len(runs)}. Use the menu for all runs.")
    await ctx.reply(embed=embed, view=RunsSelectView(runs))


# ---------------------------------------------------------------------------
# Discord events
# ---------------------------------------------------------------------------


@client.event
async def on_ready():
    print(f"Logged in as {client.user} (id={client.user.id})", flush=True)
    found = []
    for guild in client.guilds:
        for channel in guild.text_channels:
            if (CHANNEL_ID and channel.id == CHANNEL_ID) or (
                not CHANNEL_ID and channel.name.lower() == CHANNEL_NAME.lower()
            ):
                found.append((guild.name, channel.name, channel.id))
    if found:
        for guild_name, channel_name, channel_id in found:
            print(f"Watching {guild_name} #{channel_name} ({channel_id})", flush=True)
    else:
        print(
            f"WARNING: no channel named #{CHANNEL_NAME} found. "
            "Invite the bot and check DISCORD_CHANNEL_ID.",
            flush=True,
        )


async def fetch_reference(message):
    reference = getattr(message, "reference", None)
    if not reference or not getattr(reference, "message_id", None):
        return None
    try:
        return await message.channel.fetch_message(reference.message_id)
    except Exception:
        return None


@client.event
async def on_message(message):
    global INTENT_WARNING_SHOWN

    if message.author.id == client.user.id:
        return
    if message.author.bot and not ALLOW_BOTS:
        return
    if message.content.startswith(client.command_prefix):
        ctx = await client.get_context(message)
        if ctx.command is not None:
            await client.invoke(ctx)
            return
    if not is_target(message):
        return

    reference = None
    if getattr(message, "reference", None):
        reference = await fetch_reference(message)

    post = extract_post(message, reference)
    if not post:
        if not getattr(message, "content", "") and not INTENT_WARNING_SHOWN:
            INTENT_WARNING_SHOWN = True
            print(
                "WARNING: a message had no readable content. Enable the "
                "Message Content intent in the Discord Developer Portal.",
                flush=True,
            )
        return

    payload = payload_for(message, post)
    print(
        f"Pulling {message.id} ({len(post['text'])} chars) from "
        f"#{getattr(message.channel, 'name', '?')}",
        flush=True,
    )

    try:
        await message.add_reaction("⏳")
    except Exception:
        pass

    async with QUEUE:
        try:
            result = await asyncio.to_thread(ingest, payload)
        except Exception as exc:
            print(f"Ingest failed: {exc}", flush=True)
            traceback.print_exc()
            try:
                await message.add_reaction("❌")
                if REPLY:
                    await message.reply(
                        "Could not publish that post: " + html.escape(str(exc)[:300]),
                        mention_author=False,
                        allowed_mentions=discord.AllowedMentions.none(),
                    )
            except Exception:
                pass
            return

    event = result.get("event") or {}
    duplicate = bool(result.get("duplicate"))

    try:
        await message.remove_reaction("⏳", client.user)
    except Exception:
        pass
    try:
        await message.add_reaction("♻️" if duplicate else "✅")
    except Exception:
        pass

    if REPLY:
        try:
            await message.reply(
                summary_line(event, duplicate),
                mention_author=False,
                allowed_mentions=discord.AllowedMentions.none(),
                view=AddRunDetailsView(event.get("id")),
            )
        except Exception as exc:
            print(f"Reply failed: {exc}", flush=True)

    print(
        f"Published event {event.get('id')}: {event.get('title')!r} "
        f"{event.get('fleet') or 'rail'} {event.get('interest_score')}/10",
        flush=True,
    )


@client.event
async def on_error(event_method, *args, **kwargs):
    print(f"Discord event {event_method} failed:", flush=True)
    traceback.print_exc()


def main():
    if not CHANNEL_ID and not CHANNEL_NAME:
        raise SystemExit("Set DISCORD_CHANNEL_ID or DISCORD_CHANNEL_NAME.")
    print(
        f"Starting OpenRailsNSW Discord bot; target "
        f"{CHANNEL_ID or '#' + CHANNEL_NAME}; server {OPENRAILS_URL}",
        flush=True,
    )
    try:
        client.run(TOKEN, log_handler=None)
    except discord.PrivilegedIntentsRequired:
        print(
            "Discord refused the connection: enable the Message Content intent "
            "for this bot in the Developer Portal.",
            file=sys.stderr,
            flush=True,
        )
        raise SystemExit(1)


if __name__ == "__main__":
    main()
