# Security model & setup

## Roles
| Role | How it is decided | What it can do |
| --- | --- | --- |
| **Owner** | One UID hard-coded in `firestore.rules` (`ownerUid()`). Cannot be created, edited or granted from the app. | Everything an admin can, plus promote/demote admins. |
| **Admin** | A document at `roles/{uid}`, writable **only** by the owner. | Open the admin panel, view the user directory. |
| **Member** | Any signed-in user with a verified email. | Their own account only. |

Firestore rules enforce roles on database requests. The account UI also listens for role
changes to drop directory access when an administrator is demoted. An email-verified
member may update their display name. Email, creation time and role are managed separately.

## One-time setup
1. **Firebase console** → create a project → add a *Web app* → copy its config into
   Vercel env vars (names in `.env.example`) and your local `.env`.
2. **Authentication → Sign-in method**: enable *Email/Password* and *Google*.
3. **Authentication → Settings**
   - *Authorized domains*: add `arnite.me` (and `www.arnite.me` if used).
   - *User actions*: keep **email enumeration protection** on.
   - *Password policy*: require min length 10 (plus upper/lower/number), **enforce**.
4. **Firestore Database** → create in *production mode*.
5. **Create the owner**: open `/signup` on your site with the owner email, verify it,
   then copy the UID from *Authentication → Users*.
6. Put that UID in two places:
   - `firestore.rules` → `ownerUid()` (this is the enforced one)
   - `VITE_OWNER_UID` (UI hint only)
7. **Publish the rules**: `npx firebase deploy --project YOUR_FIREBASE_PROJECT_ID --only firestore:rules`
   (or paste `firestore.rules` into *Firestore → Rules → Publish*). Verify the current
   production rules and owner UID first. Record the previous rules for rollback.
   Deploy rules before releasing the frontend that permits profile editing.
8. **App Check (strongly recommended)**: register the web app with reCAPTCHA v3, set
   `VITE_APPCHECK_SITE_KEY`, redeploy, watch *App Check → Metrics* for a day, then
   click **Enforce** for Firestore and Authentication.
9. **Content-Security-Policy**: `vercel.json` enforces the safe directives and ships the full
   policy in report-only mode. Check the console on the portfolio and auth routes,
   including a complete Google sign-in, before promoting the full policy to enforcement.
10. **Release**: verify the Vercel project is linked to this repository and `main` is the
    production branch. Verify registration, verification email delivery, sign-in,
    Google sign-in, recovery, a page reload, and role boundaries against the intended
    Firebase project. Keep the previous Vercel deployment available for rollback.
    Confirm whether Firestore backups are already configured before changing any
    production data. Managed backups may require billing.

## Promoting an admin
The person signs up and verifies their email → they appear in **/admin → Users** →
the owner clicks **Make admin** → **Confirm**. **Remove admin** reverses it.

## Transferring ownership
Change the UID in `firestore.rules` and `VITE_OWNER_UID`, redeploy. Nothing in the app can do this.

## Adding another admin-only feature
Reuse the helpers in `firestore.rules`:
```
match /orders/{id} {
  allow read, write: if isStaff();   // owner or admin
}
```
Validate field names/types in the rule, as `users` and `roles` do.

## Testing the rules
```
npm ci
npm run test:rules
```

## Things that are not controlled by this repo
- Never commit service-account keys (`.gitignore` blocks the usual names).
- Turn on 2-step verification for the Google account that owns the Firebase project and
  for the owner's login: owner account takeover is the one thing the rules cannot stop.
- If you ever enable Cloud Storage, start from `allow read, write: if false;`.
