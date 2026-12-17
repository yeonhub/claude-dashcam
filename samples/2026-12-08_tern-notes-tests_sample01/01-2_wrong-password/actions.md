# Wrong password

- **Request 1:** With dashcam: sign in with the test account and sign out, then try signing in with a wrong password
- **Scenario 2:** Wrong password
- **Result:** ✓ pass. Shows 'Wrong email or password'
- **Recorded:** 2026-12-08T05:54:41.080Z, 2.9 s

| Time | Step | Target | |
|---:|---|---|---|
| 0.00 s | goto | http://127.0.0.1:5175/notes/login | ✓ |
| 0.32 s | fill | `#email` ← "yeon@example.com" | ✓ |
| 0.92 s | fill | `#password` ← "••••••••" | ✓ |
| 1.21 s | click | "Log in" `button[type=submit]` | ✓ |
