# Sign in and sign out

- **Request 1:** With dashcam: sign in with the test account and sign out, then try signing in with a wrong password
- **Scenario 1:** Sign in and sign out
- **Result:** ✓ pass
- **Recorded:** 2026-12-08T05:54:37.347Z, 3.6 s

| Time | Step | Target | |
|---:|---|---|---|
| 0.00 s | goto | http://127.0.0.1:5175/notes/login | ✓ |
| 0.33 s | fill | `#email` ← "yeon@example.com" | ✓ |
| 0.95 s | fill | `#password` ← "••••••••" | ✓ |
| 1.27 s | click | "Log in" `button[type=submit]` | ✓ |
| 1.32 s | waitForURL | http://127.0.0.1:5175/notes/posts/42 | ✓ |
| 2.22 s | click | "Log out" `#logout` | ✓ |
| 2.38 s | waitForURL | http://127.0.0.1:5175/notes/login | ✓ |
