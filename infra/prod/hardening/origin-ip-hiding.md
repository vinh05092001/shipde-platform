# Origin IP hiding checklist

Goal: nobody can learn the server's public IP from DNS, certificates, mail or old records. If someone finds it anyway, the server answers them with nothing. Work through the list top to bottom and tick each item in the release record.

## 1. DNS: every record proxied, no origin record anywhere

- [ ] Every `A`, `AAAA` and `CNAME` record in the zone has the orange cloud (**Proxied**). Check with the Cloudflare dashboard **DNS → Records** filtered by "DNS only". The list must be empty, or hold only records that point at third parties, such as a mail provider verification CNAME.
- [ ] No record anywhere points at the origin IP unproxied. Typical leaks: `mail`, `smtp`, `ftp`, `cpanel`, `direct`, `origin`, `staging`, `dev`, `test`, `vpn`, `ssh`, `db`, `minio`, `grafana`. Delete them. Reach admin tools over the VPN instead ([admin-access.md](admin-access.md)).
- [ ] Staging and preview environments either run on a **different** server or sit behind the same proxied setup. A staging hostname that is DNS-only and points at the production IP exposes production.
- [ ] Wildcard records (`*.example.vn`) are proxied, or removed.
- [ ] IPv6 gets the same treatment: if the server has an IPv6 address, no unproxied `AAAA` record points at it.
- [ ] From a machine outside the VPN: `dig +short <every hostname you have ever used>` returns only Cloudflare addresses (`104.16.0.0/13`, `172.64.0.0/13` and the rest of https://www.cloudflare.com/ips-v4).

## 2. Mail does not reveal the origin

- [ ] Outbound mail (verification, password reset, notifications) goes through a third-party SMTP or API provider, such as Amazon SES, Postmark, SendGrid or Mailgun. The server never sends mail directly to recipients. A direct send puts the origin IP in the `Received:` headers of every message.
- [ ] `MX` points at the mail provider, never at the origin.
- [ ] `SPF` lists only the provider (`v=spf1 include:<provider> -all`). There is no `ip4:<origin>` and no `a`/`mx` mechanism that resolves to the origin.
- [ ] DKIM and DMARC come from the provider. Do not run Postfix or Exim listening on the public interface.
- [ ] Inbound mail, if any, goes to the provider. There is no `mail.example.vn` A record for the origin.

## 3. TLS does not reveal the origin

- [ ] The origin certificate is a **Cloudflare Origin CA** certificate. It is trusted only by Cloudflare and does not appear in public Certificate Transparency logs. Do not request a Let's Encrypt or other public certificate for a hostname whose DNS (even briefly) points at the origin: CT logs and scanners such as Censys map the certificate to the IP within hours.
- [ ] The ingress **rejects unknown SNI and direct-IP requests**. In [nginx-ingress.conf](ingress/nginx-ingress.conf) the `default_server` has `ssl_reject_handshake on`, so a scanner that connects to `https://<ip>/` gets no certificate and learns no hostname. Our server block returns `444` (close without a reply) for any Host that is not ours. Caddy, behind the ingress, also closes the connection for an unknown Host (`abort` in the [Caddyfile](../Caddyfile)).
- [ ] Port 443 accepts only Cloudflare source addresses ([firewall](firewall/nftables.conf)), and the ingress requires the Authenticated Origin Pulls client certificate. Scanners from other networks cannot complete a TCP handshake.
- [ ] Port 80 is closed on the origin. Cloudflare handles the HTTP-to-HTTPS redirect.

## 4. Application responses do not reveal the origin

- [ ] Error pages, emails and API responses never include the server hostname or IP. Check `os.hostname()` in logs that reach users, the `Server`/`Via`/`X-Powered-By` headers (Nest and Next already drop `X-Powered-By`), and absolute URLs built from the request Host. Always use `FRONTEND_URL` and `NEXT_PUBLIC_API_URL`.
- [ ] The web app does not load anything from the origin IP directly, and no image, webhook callback or OAuth redirect URL uses an unproxied hostname.
- [ ] Carrier webhook callback URLs registered with GHN and other carriers use the proxied `API_HOST`.

## 5. Rotate the IP once after go-live if it was ever exposed

DNS history services (SecurityTrails, ViewDNS, DNSDumpster, Censys and Shodan certificate history) keep old records forever. If the server's IP was **ever** published, it is exposed for good. That includes a DNS-only record, a Let's Encrypt certificate, a direct-sent email, or an old hosting setup on the same IP.

1. Search the current IP on those services. If it shows up with any of your hostnames, plan a rotation.
2. Get a new public IP from the provider (new VM or floating/elastic IP). Do not reuse a released one.
3. Bring the new address up with the full hardening (firewall, ingress, AOP) **before** any DNS change. Never create a DNS-only record for it, even for testing. Test through Cloudflare with a temporary proxied hostname, or with `curl --resolve` from inside the VPN.
4. Switch the proxied records' origin to the new IP. Because the records are proxied, the public DNS answer does not change, so there is no propagation wait for viewers.
5. Release the old IP. Re-run the search a week later: the new IP must not appear.

## 6. Outbound traffic shows the IP to the parties you call

Even with perfect inbound hiding, every outbound connection carries the server's source IP. Carrier APIs (GHN, GHTK and others), the SMTP or API mail provider, webhook targets, object storage and package mirrors all see it. Carriers and providers are trusted parties, so this is usually acceptable. The risk is that a compromised or curious third party, or any URL the server is made to fetch, learns the origin.

| Option                                  | What it does                                                                                                                                                                                                       | Trade-offs                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Accept (default)**                    | Outbound goes straight out from the origin IP.                                                                                                                                                                     | Simple and fastest. The IP is known to carriers and providers. Keep the inbound firewall strict, so knowing the IP gains an attacker nothing: port 443 is Cloudflare-only and everything else is dropped.                                                                                                                                                                                         |
| **Separate egress IP**                  | Route outbound through a second IP on the same provider (a NAT gateway, or a second floating IP used as the source address).                                                                                       | The inbound IP is never revealed by outbound calls. Costs one more IP and some network setup. Some carriers allow-list the caller's IP; register the egress IP with them.                                                                                                                                                                                                                         |
| **Egress proxy**                        | A small proxy VM (Squid or tinyproxy, or a provider NAT) that the API reaches over the private network. Set `HTTPS_PROXY` for the API and worker units, with `NO_PROXY` covering localhost and the private ranges. | Hides the origin and gives one place to log and allow-list outbound domains (carrier hosts, mail API, S3), which also blocks server-side request forgery to arbitrary hosts. Adds a hop of latency (about 1 to 5 ms in the same region) and a single point of failure, so the proxy needs its own monitoring. Bun and Node `fetch` honour `HTTPS_PROXY` only when configured; verify each client. |
| **Cloudflare WARP / Zero Trust egress** | Routes server egress through Cloudflare with dedicated egress IPs.                                                                                                                                                 | Managed and hides the origin. Needs a paid plan for dedicated IPs. Shared egress IPs may be rate-limited by carriers.                                                                                                                                                                                                                                                                             |

Whatever you choose, **never let user input choose an outbound URL** without an allow-list. A server-side request forgery bug is the fastest way to leak the origin.

## Acceptance

From a network outside the VPN and outside Cloudflare:

```sh
# 1. DNS only shows Cloudflare.
for h in app api www mail ftp staging direct origin; do dig +short "$h.example.vn"; done
# 2. Direct IP: no TCP handshake on 443 (firewall), nothing on 22/80/5432/6379/9000.
nc -vz -w 3 <origin-ip> 443 22 80 5432 6379 9000     # all time out
# 3. From a Cloudflare-free host that IS allowed (e.g. temporarily add your IP in staging only):
curl -vk --resolve api.example.vn:443:<origin-ip> https://api.example.vn/   # handshake fails: no client certificate
curl -vk https://<origin-ip>/                                               # handshake rejected: no SNI match
```
