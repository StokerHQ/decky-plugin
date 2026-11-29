# Stoker for the Steam Deck

A [Decky Loader](https://decky.xyz) plugin that puts a Stoker library into Steam's Game Mode. Stoker's headless
launcher (`stoker-launcher serve`, a systemd user service) does all the work - downloads, installs, cloud saves,
achievements, play time; this plugin is how Steam's interface shows it. SteamOS has no WebKitGTK, so the launcher has
no window of its own on a Deck.

The design is Stoker's `memory-bank/design/steam-deck.md`. In short:

- **The backend** (`main.py`) is a client of the launcher's bridge socket, `$XDG_RUNTIME_DIR/stoker-bridge.sock`, which
  only the same user can open; it checks the socket's peer is that user before sending anything. It passes the
  frontend's calls through and forwards what the launcher pushes (downloads, running games) as `stoker_event`.
- **The frontend** (`src/`) feeds Steam's own interface where Steam has one, and draws its own only where it has not:
  the quick-access panel for the server, signing in and downloads.
- **Games are Steam shortcuts** (to come): each runs through Steam's own Proton, with the launch options
  `stoker-launcher play <game-id> -- %command%`, so Steam's overlay, Steam Input and gamescope treat it as their own and
  Stoker adds saves, integrations and play time around the start.

## Requirements

- Stoker's Linux launcher on the Deck, running as a service: `stoker-launcher service install`.
- Decky Loader 3.

## Building

```sh
pnpm install
pnpm typecheck
pnpm build        # dist/index.js
```

A plugin is the folder `stoker/` under `~/homebrew/plugins` holding `plugin.json`, `package.json`, `main.py`,
`dist/` and `LICENSE`. It runs as the `deck` user (no `root` flag), which is what lets it open the launcher's socket.

## Licence

AGPL-3.0-or-later. The project layout follows Decky's
[plugin template](https://github.com/SteamDeckHomebrew/decky-plugin-template) (BSD-3-Clause).
