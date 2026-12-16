# Skyrocket

A multiplayer play-money rocket game. Everyone watches the same rocket climb through the atmosphere, into orbit and past the Moon while the multiplier rises. Cash out before it explodes.

- **Play:** https://abhi1628.github.io/skyrocket/
- **Admin (mission control):** https://abhi1628.github.io/skyrocket/admin.html
- **Setup guide:** [SETUP.md](SETUP.md)

## Features

- Instant guest play, with optional Google sign-in to keep progress
- Shared launches in real time: see other pilots' bets and cash outs
- Drop stage: bank half your bet mid-flight
- Auto cash out and auto bet
- Missions, XP, levels and unlockable rocket skins
- Space zones with altitude, sound effects and haptics
- Server-decided crash points and server-checked bets (Supabase)
- Admin page: pause, limits, house edge, players, credits, bans, launch history

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `assets/game.css`, `assets/game.js` | The game |
| `admin.html`, `assets/admin.js` | Mission control |
| `config.js` | Your Supabase URL and publishable key |
| `supabase/setup.sql` | The whole database: tables, rules and game logic |

Plain HTML and JavaScript with no build step. GitHub Pages serves the files as they are.

Play credits only: no real money can be deposited, won or withdrawn.
