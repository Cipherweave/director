# Director relay

Lets a laptop reach a Director on another computer from any network. Both open a connection outward
to this relay on port 443; it pairs them and passes bytes on. Director's own TLS 1.3 connection runs
inside, pinned to the certificate of the home computer, so the relay can read and change nothing. It
has no accounts and no database, and writes nothing down.

It does see: addresses of both sides, times, sizes, and the name of the room (a digest of a key that
is used for nothing else).

## Your own free relay

Director brings no relay with it; each person sets up their own. On Cloudflare's free plan this needs no
payment card, and over the free limits the relay refuses instead of costing something. Do not use an account
with the paid Workers plan: there the same calls are billed, and strangers can make them.

You need [Node.js](https://nodejs.org) 22 or newer and a copy of this repository (**Code → Download ZIP**).

1. Make a free account at [cloudflare.com](https://www.cloudflare.com) and confirm your mail address.
2. Open a terminal in the folder `cloud/apps/director-relay`, run `npx wrangler@4 login` and allow it in the browser.
3. Run `npx wrangler@4 deploy`. The first time it asks for a name for your address. Choose one that does not say
   who you are: it stands in every link you share.
4. It prints the address, `director-relay.<your name>.workers.dev`. A new address can take a few minutes to work.
5. In Director, on the computer you share, put it into **Settings → Sharing → Relay**. The other computers need
   nothing: the link carries it.

Keep the address out of public places: whoever knows it can use up your free day, though not get in.
`npx wrangler@4 delete` takes the relay away again.

## The files

- `src/room.ts` all the rules, free of any platform; `src/protocol.ts` what Director's side
  (`src/director/relay-line.ts`) shares with it.
- `src/worker.ts` Cloudflare: one Durable Object for each room. It sleeps while nothing passes.
- `src/node.ts`, `src/main.ts` a plain Node program, for tests and a server of one's own.

## What passes

| Path | Who | Then |
| --- | --- | --- |
| `/<room>/home` | the home computer, waits | gets a number, signs it for this relay and room, hears of guests |
| `/<room>/guest` | a laptop | `go`, then bytes |
| `/<room>/take/<ticket>` | the home computer, for one guest | `go`, then bytes |

Each side says how much it took. Nobody may have more than 1 MB on its way to the other side, so the
relay never holds more than that for a slow one; whoever breaks this loses that one line.

## Limits

64 KB a block. In a room 24 guests, 8 of one address; new ones 20 a minute of one address, 300 in all.
At the door 60 calls a minute of one address. A line where nobody speaks for 10 minutes ends. When a
room is full, one that came in the last 20 seconds makes place, never one that has stayed.

## Cost on Cloudflare's free plan

Waiting costs nothing: pings are answered in its sleep. A connected laptop keeps the object awake,
450 GB-s an hour of 13,000 a day: about 28 hours of connection a day, all users together. Requests,
measured with a board of 11,774 made-up agents: about 100 an hour when nothing happens, about 800 with
four changes a second, of 100,000 a day. Over the limit it refuses until 00:00 UTC.

Whoever knows the address of a relay can use up its free day by calling it. Nobody gets in by that,
but nobody can connect either.

Whoever once had a link knows the room and can keep it full. “New address” in Director's settings
(Sharing) makes a new room; every trusted device then needs a new link.

## Running it

`RELAY_NAME=relay.example.org PORT=8080 pnpm start` behind a program that does TLS and sets
`X-Forwarded-For`, or with `RELAY_KEY` and `RELAY_CERT` (files) to do TLS itself. `RELAY_NAME` is the
address people use: the home computer signs it.

To try a relay that runs, with both of Director's sides, from the top folder: `RELAY_TRIAL=<address> pnpm exec vitest run
--config config/agent-map/vitest.config.mjs src/director/relay-live.test.ts`
