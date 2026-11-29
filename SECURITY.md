# Security Policy

## Credential Handling

- **Never commit your osu! OAuth `clientSecret`**, `.env` files, `config.json`, `config.local.json`, or anything under `.secrets/`.
- Supply your osu! OAuth credentials locally via the `OSU_CLIENT_SECRET` environment variable or an untracked `config.local.json` / `.secrets/osu.json` file.
- `osuLiveTrack` binds to `127.0.0.1` (loopback only), validates `Host` and `Origin` headers, requires a per-run admin token on state-changing routes, and never exposes `clientSecret` or bearer tokens in API responses, SSE frames, or logs.

## Reporting a Vulnerability

If you discover a security issue (such as secret exposure, CSRF/DNS-rebinding bypass, or path traversal), please open a private security advisory on GitHub or report it directly to the maintainer via GitHub (`Vioxniv`) instead of posting exploit details in a public issue.
