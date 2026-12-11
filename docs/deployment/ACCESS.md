# Application authentication policy

The active production boundary is first-party e-mail/password authentication backed by D1:

- `AUTH_PROVIDER=app-password`;
- registration mode is `REGISTRATION_MODE=hybrid`; open self-registration is controlled by `PUBLIC_SIGNUP_ENABLED` (`true` for the public launch, `false` for invite-only). `npm run deploy:config-check` accepts either value but requires a configured `EMAIL_FROM`, `RESEND_API_KEY`, every legal value and, in production, `LEGAL_DOCUMENTS_APPROVED=true`;
- legal values, `EMAIL_FROM` and `SECURITY_CONTACT_EMAIL` may be plain `vars` or be listed in `secrets.required`; `ORBITA_ADMIN_USER_IDS` must be a secret and is rejected in `vars`;
- passwords are never stored as plaintext. The browser stretches the password with PBKDF2-HMAC-SHA-256 (600k iterations, salted with the normalized e-mail, `lib/password-proof.ts`) and sends the resulting proof; the server stores `SHA-256(random salt || proof)` (`lib/password.ts`). This keeps every auth request far below the Workers Free 10 ms CPU limit while an offline attacker still pays 600k iterations per guess and per account. Legacy server-side PBKDF2 hashes are verified once and upgraded on the next login. The password-reset form asks for the account e-mail because the proof is salted with it;
- PDF reports (adult and teen) are rendered in the browser from the report JSON with fonts from `/fonts/*.ttf`; the Worker never renders PDFs (0.6–1 s of CPU each);
- sessions use opaque, hashed, expiring D1 records and an HttpOnly `__Host-` cookie in production;
- e-mail verification is required before a session is issued;
- state-changing requests require same-origin checks and CSRF validation;
- admin access requires the stored `users.role=admin` or an explicit server-side allowlist.

Cloudflare Access and dispatch-owned ChatGPT identity headers are not active integrations for this application. The Worker strips those headers instead of treating client-supplied identity as authentication. Do not re-enable a header-based provider without a separate security review.

Verification:

1. unauthenticated `/api/account` and protected pages return `401` or redirect to `/auth`;
2. a new account cannot be created without the required legal consents and, by default, an invite;
3. an unverified account cannot log in;
4. login, registration, verification, password-reset and invite endpoints return rate-limit responses after repeated attempts;
5. two authenticated identities verify cross-user `404`/`401` behavior for assessment, report, PDF and export;
6. a non-admin identity cannot access `/admin` or `/api/admin/*`.

Production launch remains blocked until the e-mail sender, D1/R2 bindings, rate-limit secret, legal operator details and an operational incident/recovery process are configured.
