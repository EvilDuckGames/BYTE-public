# BYTE custom domains (BYOD): owner's guide

BYOD lets someone who owns a domain point it at BYTE, so BYTE also opens at their address.
It is **off** until you switch it on. Nothing in this guide has been done on the server.

## How it works, in short

1. On `byte://domains` a person types their hostname. BYTE gives them a TXT record to add.
2. BYTE looks the TXT record up through public DNS servers. Only someone who controls the
   domain's DNS can pass. That is the protection against claiming someone else's domain.
3. They point the hostname at BYTE (CNAME to `BYOD_TARGET`). BYTE checks it does.
4. BYTE opens the domain over HTTPS through Caddy. That makes Caddy fetch a certificate
   ("On-Demand TLS"). Caddy first asks BYTE whether the name is allowed; BYTE says yes only
   for verified, not disabled domains.
5. The domain is Active. Every 6 hours BYTE checks again; three failed checks in a row pause it.

## What protects what

| Risk | Protection |
| --- | --- |
| Claiming a domain you do not own | TXT record check through public DNS (1.1.1.1, 8.8.8.8). A second claim on an active domain changes nothing unless it passes its own TXT check. |
| Making Caddy fetch certificates for random names | Caddy's `ask` question; BYTE answers yes only for verified domains. The question is answered only to this machine itself. |
| Reaching private services through a custom domain | A custom domain reaches only BYTE's public port. `/admin`, the bot API and the ask address are refused both in Caddy and in BYTE. IPs, `localhost`, `.local`, `.internal`, wildcards and BYTE's own names cannot be added. Domains pointing at private addresses are refused. |
| Affecting unrelated sites on the server | Sites named in the Caddyfile always win over the catch-all. BYTE serves a custom host only if it is Active. |
| Flooding | 6 new domains per hour and 3 domains in total per internet address, 40 checks per hour, 500 domains overall. |
| Abuse | Owner page > Community > Domains: Disable or Remove any domain. |

## Settings

In `/etc/byte/byte.env` (copy `deploy/byte.env.example`, `sudo chmod 600`):

| Setting | Meaning |
| --- | --- |
| `BYOD` | `off` (default), `invite` or `public` |
| `BYOD_TARGET` | the address people point at: `byte.example.com` |
| `BYOD_INVITE_CODE` | for `invite`: the code people must enter |
| `BYOD_RESERVED` | BYTE's own names, which nobody may add |
| `BYOD_PER_PERSON` | domains per person (default 3) |
| `BYOD_BOT_SECRET` | only for the Discord bot, see `docs/BYOD_DISCORD_BOT_SETUP.md` |

## Switching it on for a test with your own domain

Short way: `bash ~/byte/deploy/enable-byod.sh <invite-code>` (or `--public`) does steps 3 to 5 below and puts
Caddy back by itself if anything goes wrong. `bash ~/byte/deploy/doctor.sh` shows the state of everything
afterwards. The long way, step by step:

Do these in order. Each one needs your go-ahead; none has been done.

1. **Deploy this version of BYTE** the usual way.
2. **Service file** (once): `sudo cp ~/byte/deploy/byte.service /etc/systemd/system/byte.service && sudo systemctl daemon-reload`.
   The only change is one line that reads `/etc/byte/byte.env` if it exists.
3. **Settings**: create `/etc/byte/byte.env` with `BYOD=invite`, a `BYOD_INVITE_CODE` only you know,
   `BYOD_TARGET` and `BYOD_RESERVED`. Restart BYTE: `sudo systemctl restart byte`.
   `byte://domains` now shows the form and asks for the code. Nobody without the code can add anything.
4. **Caddy**: add the two parts of `deploy/byod.caddy` to the server's Caddyfile (the global
   `on_demand_tls` block at the very top, and the `https://` catch-all site). Then:

   ```bash
   sudo caddy validate --config /etc/caddy/Caddyfile
   sudo systemctl reload caddy
   ```

   **This Caddy part has not been tried on a real Caddy yet.** If `validate` complains, do not
   reload. After the reload, check that `https://byte.example.com` still works.
5. **Router/firewall**: nothing new. Custom domains come in on the same ports 80/443 as now.
6. **Your test domain**: pick a subdomain you control that is not used for anything, for
   example `byod-test.<a domain of yours>`. On `byte://domains` enter it with the invite code,
   add the TXT and CNAME records it shows at your DNS provider, press Check.
   The first Check after DNS is right can say "certificate is not ready yet": wait a moment, press again.
7. **Look at the result**: open `https://<your test domain>/`. BYTE should load, games and both
   engines included. `https://<your test domain>/admin` must answer 404.

Things to watch in that first test, because they could not be tested here:

- Caddy accepting the config and getting the certificate.
- BYTE's own check reaching Caddy at `127.0.0.1:443`. If Caddy does not listen there, set
  `BYOD_PROBE_ADDR=<address>:443` in `byte.env`.
- If `byte.example.com` is behind a proxy service (Cloudflare's orange cloud), a CNAME
  to it will not work for other people's domains. `BYOD_TARGET` then has to be a name that
  points straight at the server.
- Games on a custom domain: they load from `other.byte.example.com` as on the main address.

## Opening it to everyone

Only after the test works and you decide to: set `BYOD=public` in `/etc/byte/byte.env` and
restart BYTE. To close it again set `BYOD=off` and restart: connected domains stop being
served and Caddy stops getting certificates for them. Their records stay in
`/var/lib/byte/data/byod.json`.

## Day to day

- Owner page > Community > Domains: every domain, its state, last check, certificate, and the
  Discord announcements. Actions: Disable, Allow again, Check now, Remove; for announcements:
  Hold back, Try again, Remove from Discord, Pause all. Every action is written to the log shown there.
- `byte://status` gets a "Custom domains" line while BYOD is on.

## Known limits

- A domain the owner disables stays disabled: its owner cannot remove it and add it again, and a new claim
  for the same name is refused even with the right TXT record. "Allow again" on the owner page lifts that,
  and the TXT record is then checked again before the domain is served.

- A person's list of domains lives in their browser (a manage key per domain). Clearing the
  browser loses the key; the domain keeps working, and you can remove it for them. They can
  also claim it again and pass the TXT check, which replaces the old record.
- "One person" for the limits means one internet address.
- Discord posts are anonymous: BYTE has no Discord sign-in, so a post never names who added the domain.
- A plain `http://` visit to a custom domain is not redirected to `https://` by this config.
