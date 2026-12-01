# Security

This project runs a content studio on the owner's own laptop. Its security rules are short and strict.

## What is protected, and how

| Risk | Protection |
|---|---|
| Someone on the network opens the office | The office listens on `127.0.0.1` only and refuses any other address. |
| A web page tricks the browser into using the office (DNS rebinding) | Every request must carry the exact `Host` `127.0.0.1:<port>`; anything else gets 403. |
| A web page submits a form to the office (CSRF) | Every change needs the office's own `Origin`, the right content type and a one-time token; render uploads need a short-lived token. |
| Injected script in a page | Strict Content-Security-Policy (no outside scripts, no inline scripts), all text escaped, JSON in pages made safe against `</script>`. |
| Framing, sniffing, cross-window access | `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff`, `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin`, camera/microphone/location off. |
| Reading files outside the project (path traversal) | Every address part is matched against a strict pattern (`[a-z0-9-]`, fixed file names) before any file is opened. |
| Huge or slow requests | Body limits per route, header and request time limits, at most 64 headers. |
| Leaked API keys | Keys live only in Windows Credential Manager, never in code, Git, pages, logs or errors. Error messages are cleaned of anything that looks like a key. A secret scan runs before every push and on GitHub. |
| Runaway spending | Every paid call needs the owner's approval, a daily and a monthly budget; a broken spend record stops spending (fails closed). |
| Publishing without the owner | Nothing is posted by the software. Every video waits for the owner's Approve on the Review page. |
| Broken data after a power cut | Logs are append-only; a broken line is skipped, counted on the Health page, and a daily backup is kept. |
| Supply chain | Exact dependency versions from the lock file, installed without install scripts in CI; GitHub actions pinned to commits. |

## Tests

`company/test/security.test.ts` checks these protections on every run: hostile addresses, other hosts, posts
from other sites, oversized bodies, broken log lines, key cleaning and the secret scan.

## Reporting a problem

Please open a private security advisory on GitHub (Security → Report a vulnerability) rather than a public issue.
