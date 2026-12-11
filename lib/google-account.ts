import { getD1 } from "@/db";
import { revokeAllSessions } from "@/lib/app-auth";
import { GoogleAuthError, type GoogleIdentity } from "@/lib/google-oauth";
import { PRIVACY_DOCUMENT_VERSION, TERMS_DOCUMENT_VERSION } from "@/lib/legal-documents";
import { UNUSABLE_PASSWORD_ALGORITHM, UNUSABLE_PASSWORD_HASH } from "@/lib/password";

const PROVIDER = "google";

/**
 * Finds or creates the T-Skills user for a verified Google identity.
 *
 * - Known Google account: that user.
 * - Same e-mail, verified account: link Google to it (password unchanged).
 * - Same e-mail, NOT verified: someone may have registered the address
 *   before its owner. Google has just proven the mailbox, so the account is
 *   verified, its password (possibly chosen by that someone) is discarded,
 *   pending links and sessions are revoked, then Google is linked.
 * - Unknown e-mail: a new account, only with the user's consent to the terms.
 */
export async function resolveGoogleAccount(identity: GoogleIdentity, consent: boolean): Promise<{ userId: string; created: boolean }> {
  const database = getD1();
  const now = Date.now();

  const linked = await database
    .prepare(`SELECT u.id, u.status, u.deleted_at FROM auth_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ? AND i.subject = ? LIMIT 1`)
    .bind(PROVIDER, identity.subject)
    .first<{ id: string; status: string; deleted_at: number | null }>();
  if (linked) {
    if (linked.deleted_at || linked.status !== "active") throw new GoogleAuthError("ACCOUNT_DISABLED");
    await database.prepare(`UPDATE auth_identities SET last_login_at = ?, email = ? WHERE provider = ? AND subject = ?`).bind(now, identity.email, PROVIDER, identity.subject).run();
    return { userId: linked.id, created: false };
  }

  const existing = await database
    .prepare(`SELECT u.id, u.status, c.user_id AS credential_user_id, c.email_verified_at FROM users u LEFT JOIN auth_credentials c ON c.user_id = u.id WHERE lower(u.email) = ? AND u.deleted_at IS NULL LIMIT 1`)
    .bind(identity.email)
    .first<{ id: string; status: string; credential_user_id: string | null; email_verified_at: number | null }>();
  const linkIdentity = (userId: string) => database
    .prepare(`INSERT OR IGNORE INTO auth_identities (provider, subject, user_id, email, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(PROVIDER, identity.subject, userId, identity.email, now, now);
  const legalVersion = `${TERMS_DOCUMENT_VERSION};${PRIVACY_DOCUMENT_VERSION}`;

  if (existing) {
    if (existing.status !== "active") throw new GoogleAuthError("ACCOUNT_DISABLED");
    const statements = [];
    if (!existing.credential_user_id) {
      statements.push(database
        .prepare(`INSERT INTO auth_credentials (user_id, password_hash, password_algorithm, email_verified_at, failed_attempts, locked_until, terms_accepted_at, privacy_accepted_at, legal_version, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?)`)
        .bind(existing.id, UNUSABLE_PASSWORD_HASH, UNUSABLE_PASSWORD_ALGORITHM, now, consent ? now : null, consent ? now : null, consent ? legalVersion : null, now, now));
    } else if (!existing.email_verified_at) {
      statements.push(
        database
          .prepare(`UPDATE auth_credentials SET email_verified_at = ?, password_hash = ?, password_algorithm = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE user_id = ?`)
          .bind(now, UNUSABLE_PASSWORD_HASH, UNUSABLE_PASSWORD_ALGORITHM, now, existing.id),
        database.prepare(`UPDATE auth_tokens SET used_at = ?, consumption_nonce = NULL WHERE user_id = ? AND used_at IS NULL`).bind(now, existing.id),
      );
    }
    statements.push(linkIdentity(existing.id));
    await database.batch(statements);
    if (existing.credential_user_id && !existing.email_verified_at) await revokeAllSessions(existing.id);
    return { userId: existing.id, created: false };
  }

  if (!consent) throw new GoogleAuthError("CONSENT_REQUIRED");
  const userId = `usr_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
  await database.batch([
    database.prepare(`INSERT INTO users (id, email, full_name, role, status, locale, created_at, updated_at, deleted_at) VALUES (?, ?, NULL, 'user', 'active', 'ru', ?, ?, NULL)`).bind(userId, identity.email, now, now),
    database
      .prepare(`INSERT INTO auth_credentials (user_id, password_hash, password_algorithm, email_verified_at, failed_attempts, locked_until, terms_accepted_at, privacy_accepted_at, legal_version, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?)`)
      .bind(userId, UNUSABLE_PASSWORD_HASH, UNUSABLE_PASSWORD_ALGORITHM, now, now, now, legalVersion, now, now),
    linkIdentity(userId),
  ]);
  return { userId, created: true };
}
