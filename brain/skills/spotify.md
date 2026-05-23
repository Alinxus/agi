---
name: "media-control"
description: "Control media playback using Marrow's media tools: play, pause, skip, search."
tags: ["media", "music", "playback", "spotify", "audio"]
created: "2026-05-19"
last_used: "2026-05-19"
use_count: 0
---

# Media Control

Control media playback via Marrow's built-in media tools. These wrap the OS media session (Spotify, browser, etc.) and work on whatever is playing.

## The 4 tools

- `media_search_play(q)` — search for and play a track/artist/album
- `media_play_pause` — toggle play/pause
- `media_next` — skip to next track
- `media_prev` — go to previous track

## When to use

User says: "play X", "pause", "skip", "next song", "go back", "play something by X"

## Patterns

### "Play <artist/track>"
```
media_search_play("miles davis kind of blue")
```

### "Pause" / "Resume"
```
media_play_pause
```

### "Next" / "Skip"
```
media_next
```

### "Previous" / "Go back"
```
media_prev
```

## Notes

- Marrow does not have Spotify-specific API tools (no playlist management, device transfer, library save).
- For complex Spotify operations, use `browser_use("open Spotify and ...")` to drive the web player.
- `media_search_play` searches the OS media session — Spotify must be open and logged in.
