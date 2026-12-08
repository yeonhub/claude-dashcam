# Playground tour

- **Request 1:** With dashcam, click through every button in the playground
- **Scenario 1:** Playground tour
- **Result:** ✓ pass
- **Recorded:** 2026-12-08T05:54:52.958Z, 15.8 s

| Time | Step | Target | |
|---:|---|---|---|
| 0.01 s | goto | http://127.0.0.1:5175/ | ✓ |
| 0.44 s | click | "All levels" `#log-levels` | ✓ |
| 0.79 s | click | "Object" `#log-object` | ✓ |
| 1.12 s | click | "GET 200" `#net-ok` | ✓ |
| 1.45 s | click | "POST JSON" `#net-post-json` | ✓ |
| 1.79 s | click | "404" `#net-404` | ✓ |
| 2.20 s | click | "500" `#net-500` | ✓ |
| 2.74 s | click | "Slow 2s" `#net-slow` | ✓ |
| 5.00 s | click | "Abort after 500ms" `#net-abort` | ✓ |
| 5.72 s | click | "Connection refused" `#net-refused` | ✓ |
| 6.18 s | click | "CORS blocked" `#net-cors` | ✓ |
| 6.54 s | click | "HTML instead of JSON" `#net-html` | ✓ |
| 7.18 s | click | "TypeError" `#err-type` | ✓ |
| 7.52 s | click | "Unhandled rejection" `#err-promise` | ✓ |
| 7.85 s | click | "Broken image" `#err-img` | ✓ |
| 8.19 s | click | "localStorage set" `#st-local` | ✓ |
| 8.52 s | click | "Log in (sets cookie)" `#net-login` | ✓ |
| 8.85 s | click | "Add 300 items" `#dom-add-many` | ✓ |
| 9.22 s | click | "Block main thread 600ms" `#perf-block` | ✓ |
| 10.80 s | click | "Allocate ~30MB" `#perf-memory` | ✓ |
| 11.92 s | click | "pushState /settings" `#nav-settings` | ✓ |
| 12.28 s | fill | `#email` ← "tester@example.com" | ✓ |
| 13.29 s | fill | `#password` ← "••••••••" | ✓ |
| 14.18 s | click | "Sign in" `#form-submit` | ✓ |
| 14.93 s | click | "Full load /page2" `#nav-page2` | ✓ |
| 14.98 s | waitForURL | http://127.0.0.1:5175/page2 | ✓ |
