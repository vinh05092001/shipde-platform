# Admin access and host hardening

Use the files in this directory. Each step names its check. Keep the provider's web or serial console open the whole time, so a mistake in SSH or the firewall cannot lock you out.

## 1. SSH only over a VPN, keys only

Choose one:

- **WireGuard (self-managed).** Install `wireguard-tools` and create `wg0` with server address `10.66.0.1/24` and one peer per admin laptop. Open only UDP 51820 publicly; the [firewall](firewall/nftables.conf) does this. SSH is accepted only on `wg0`.
- **Tailscale (managed).** Install Tailscale and use ACLs that let only the `admins` group reach `tag:shipde-prod:22`. Set `ADMIN_IFACE = "tailscale0"` in `nftables.conf` and delete both the WireGuard UDP rule and the `WIREGUARD_PORT` define; the firewall check then expects no UDP rule. Tailscale needs no inbound port.
- **No VPN.** At minimum, keep port 22 closed in the firewall, except for a short allow-list of admin IPs if they are static. Fail2ban stays on. This is weaker: prefer a VPN.

Then:

1. Create named admin accounts with keys (`ssh-keygen -t ed25519`), add them to the group `shipde-admins`, and give them `sudo`. Never share one account between people.
2. Install [ssh/90-shipde-hardening.conf](ssh/90-shipde-hardening.conf) as `/etc/ssh/sshd_config.d/90-shipde-hardening.conf`. Do **not** set `ListenAddress` to the VPN address: sshd starts before the tunnel has its address, fails to bind and stays down after an unattended reboot. The firewall keeps port 22 on the VPN interface only.
3. Run `sshd -t && systemctl reload ssh`. **From a second terminal**, log in over the VPN before you close the first session.
4. Check: `ssh -o PreferredAuthentications=password admin@<vpn-ip>` is refused, `ssh root@<vpn-ip>` is refused, and `nc -vz -w 3 <public-ip> 22` from outside times out. Then `systemctl reboot` once and confirm you can log in over the VPN again (`systemctl is-active ssh` is `active`) before enabling automatic reboots.

## 2. Firewall

1. `apt install nftables curl`, copy [firewall/update-cloudflare-ips.sh](firewall/update-cloudflare-ips.sh) to `/usr/local/sbin/` (mode 0755), and run it once with `DRY_RUN=1`. That checks the fetched lists with `nft -c` and creates `/var/lib/shipde-firewall/cloudflare.nft` without touching the live rules. A rerun is safe: a list that fails parsing or `nft -c` leaves the existing include and its last good copy untouched and exits 1.
2. Keep the running file: `cp -a /etc/nftables.conf /etc/nftables.conf.bak`. Write [firewall/nftables.conf](firewall/nftables.conf) with your `ADMIN_IFACE` to `/etc/nftables.conf.new` and run `nft -c -f /etc/nftables.conf.new`. Only if that passes, `mv /etc/nftables.conf.new /etc/nftables.conf`; otherwise the `.bak` stays in force and nothing changed. Then run `systemctl enable nftables`, `systemctl reload-or-restart nftables` and `/usr/local/sbin/update-cloudflare-ips.sh --verify`. `enable --now` alone leaves an already-running service on its old rules; the reload loads the new file, and `--verify` reads the **live** ruleset. It fails unless the `inet shipde_edge` table is active (not `dormant`), the complete ordered input chain equals the shipped chain rendered with your `ADMIN_IFACE` and `WIREGUARD_PORT` (so an extra SSH rule on a public interface, a missing VPN rule or a wrong UDP port fails), and both live sets equal the validated list exactly. If the reload or `--verify` fails, restore with `cp -a /etc/nftables.conf.bak /etc/nftables.conf && systemctl reload-or-restart nftables`. The file replaces only the `inet shipde_edge` table, so fail2ban or Docker tables survive a reload. Repeat this step after every edit. If you change the input chain, change `CHAIN_TEMPLATE` in the script the same way, or every refresh fails.
3. Install [the service](firewall/shipde-cloudflare-ips.service) and [the timer](firewall/shipde-cloudflare-ips.timer) in `/etc/systemd/system/`, then run `systemctl enable --now shipde-cloudflare-ips.timer`.
4. Check: `nft list set inet shipde_edge cloudflare_v4` shows the ranges. Every timer run also compares the live ruleset with the shipped rules and the validated list, re-applies the list once on drift, and fails if the drift remains. A feed with a prefix broader than IPv4 /12 or IPv6 /29, or more than 2^22 IPv4 addresses or 64 IPv6 /32s in total, is rejected and the last good list is kept, as is any entry that does not parse as an IPv4 or IPv6 prefix or has host bits set. `systemctl list-timers shipde-cloudflare-ips.timer` shows the next run. If a fetch fails, the script keeps the last good list and the unit shows `failed`. Alert on `systemctl is-failed shipde-cloudflare-ips.service`.
5. **Docker caveat.** If any service runs in Docker with a published port (`-p 5432:5432`), Docker adds its own rules that bypass the `input` chain. Publish only on loopback (`-p 127.0.0.1:5432:5432`), or run the services natively as below.

## 3. Private services listen on loopback only

| Service                  | Setting                                                                                                                                                                                                                                                       | Check                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| PostgreSQL               | `listen_addresses = 'localhost'`. `pg_hba.conf` allows `host ... 127.0.0.1/32 scram-sha-256` only                                                                                                                                                             | `ss -ltnp \| grep 5432` shows `127.0.0.1`         |
| Redis                    | `bind 127.0.0.1 -::1`, `protected-mode yes`, `requirepass` (or ACL users), `rename-command FLUSHALL ""`                                                                                                                                                       | `ss -ltnp \| grep 6379`                           |
| MinIO / S3               | `MINIO_ADDRESS=127.0.0.1:9000`, `MINIO_CONSOLE_ADDRESS=127.0.0.1:9001` (console reached over the VPN or an SSH tunnel)                                                                                                                                        | `ss -ltnp \| grep 900`                            |
| Caddy                    | `bind 127.0.0.1` (shipped [Caddyfile](../Caddyfile)), `admin off`                                                                                                                                                                                             | `ss -ltnp \| grep caddy`                          |
| PgBouncer (optional)     | `listen_addr = 127.0.0.1` ([pgbouncer.ini](postgres/pgbouncer.ini))                                                                                                                                                                                           | `ss -ltnp \| grep 6432`                           |
| Next                     | `next start -H 127.0.0.1` ([web unit](systemd/shipde-web.service))                                                                                                                                                                                            | `ss -ltnp \| grep 3000`                           |
| Nest API / worker health | `LISTEN_HOST`: production defaults to `127.0.0.1` and refuses `0.0.0.0`, `::` and hostnames; set one private interface address only if Caddy runs elsewhere. The units also `Requires=nftables.service`, so they do not start if the firewall failed to load. | `ss -ltnp \| grep -E '300[12]'` shows `127.0.0.1` |

The only public listener is the TLS ingress on port 443, plus WireGuard on UDP 51820 if you use it.

## 4. Non-root service user and sandboxed units

1. `useradd --system --home /opt/shipde --shell /usr/sbin/nologin shipde`. Releases unpack to `/opt/shipde/releases/<sha>`, owned by `root:shipde` with mode `0750`; `current` is a symlink to the active release. The service user cannot modify its own code.
2. Environment files `/etc/shipde/{common,api,worker,web}.env` are `root:shipde 0640` and hold the secrets named in [../README.md](../README.md). They are never stored in the repository.
3. Install [shipde-api.service](systemd/shipde-api.service), [shipde-worker.service](systemd/shipde-worker.service) and [shipde-web.service](systemd/shipde-web.service). Add [shipde-sandbox.conf](systemd/shipde-sandbox.conf) to each as `/etc/systemd/system/<unit>.d/10-sandbox.conf`. It sets `User=shipde`, `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`, kernel and cgroup protection, an empty capability set, `@system-service` syscalls and IPv4/IPv6/Unix sockets only. Each unit writes only to its own `StateDirectory` (`ReadWritePaths=/var/lib/shipde-<svc>`).
4. Run `systemctl daemon-reload && systemctl enable --now shipde-api shipde-worker shipde-web`, then `systemd-analyze security shipde-api.service`. The target is an exposure score of 3.0 or less ("OK"). Run the API readiness check from [phase-4-tls-cdn.md](../phase-4-tls-cdn.md) afterwards. If a unit fails with `EACCES` or `EROFS`, add only that exact path to its `ReadWritePaths`.

## 5. Fail2ban and automatic security updates

- `apt install fail2ban`, then copy [ssh/fail2ban-shipde.local](ssh/fail2ban-shipde.local) to `/etc/fail2ban/jail.d/shipde.local` and run `systemctl enable --now fail2ban`. Check with `fail2ban-client status sshd`. Do **not** add HTTP jails: behind Cloudflare every HTTP peer is a Cloudflare address. HTTP abuse is handled by Cloudflare rules and the API throttle.
- `apt install unattended-upgrades`, run `dpkg-reconfigure -plow unattended-upgrades`, and copy [apt/52shipde-unattended-upgrades](apt/52shipde-unattended-upgrades) to `/etc/apt/apt.conf.d/`. Security updates apply daily, with a reboot at 03:30 when needed. PostgreSQL and PgBouncer are held for a planned window. Check with `unattended-upgrade --dry-run --debug`.

## 6. Ongoing

- Review `journalctl -u ssh -u fail2ban --since -7d` and `last` weekly.
- Rotate admin keys when people leave: remove them from `shipde-admins` and from the VPN peers.
- Keep the provider account itself on MFA. Whoever holds the provider console holds the server.
