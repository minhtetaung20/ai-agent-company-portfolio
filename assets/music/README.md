# Music beds (licensed only)

Put licensed music here (for example Epidemic Sound tracks downloaded through Higgsfield), then add one entry
per track to `company/rules/assets.json`:

    { "id": "music-epic-01", "kind": "music", "name": "Track name", "file": "assets/music/track.mp3",
      "source": "Epidemic Sound via Higgsfield, track ID ...", "license": "Epidemic Sound personal plan, downloaded 2026-12-..",
      "added": "2026-12-..", "usableInVideo": true, "tags": ["epic"] }

The draft uses one bed per video at a constant level about 10 dB under the voice (no ducking).
Audio files here are not stored in git (licensed material); keep the license record in the registry.
