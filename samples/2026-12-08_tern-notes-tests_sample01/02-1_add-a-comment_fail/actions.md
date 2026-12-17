# Add a comment

- **Request 2:** With dashcam, add a comment to post 42
- **Scenario 1:** Add a comment
- **Result:** ✗ fail. POST /notes/api/posts/42/comments answers 500, then the page throws TypeError: Cannot read properties of undefined (reading 'user'). The comment never appears.
- **Recorded:** 2026-12-08T05:54:44.127Z, 5.0 s

| Time | Step | Target | |
|---:|---|---|---|
| 0.00 s | goto | http://127.0.0.1:5175/notes/login | ✓ |
| 0.32 s | fill | `#email` ← "yeon@example.com" | ✓ |
| 0.91 s | fill | `#password` ← "••••••••" | ✓ |
| 1.24 s | click | "Log in" `button[type=submit]` | ✓ |
| 1.25 s | waitForURL | http://127.0.0.1:5175/notes/posts/42 | ✓ |
| 1.85 s | click | "Comment box" `#comment` | ✓ |
| 1.87 s | fill | `#comment` ← "Nice post! Trying this in the desktop app." | ✓ |
| 3.73 s | click | "Add comment" `#comment-form button` | ✓ |
