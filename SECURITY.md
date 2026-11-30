# Security model & setup

## Roles
| Role | How it is decided | What it can do |
| --- | --- | --- |
| **Owner** | One UID hard-coded in `firestore.rules` (`ownerUid()`). Cannot be created, edited or granted from the app. | Everything an admin can, plus promote/demote admins. |
| **Admin** | A document at `roles/{uid}`, writable **only** by the owner. | Open the admin panel, view the user directory. |
| **Member** | Any signed-in user with a verified email. | Their own account only. |

Roles are read from Firestore on every request, so promoting or demoting someone
takes effect immediately. There are no custom claims and no server to compromise.
The browser UI only hides buttons; **`firestore.rules` is the actual gate.**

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
7. **Publish the rules**: `npx firebase-tools deploy --only firestore:rules`
   (or paste `firestore.rules` into *Firestore → Rules → Publish*).
8. **App Check (strongly recommended)**: register the web app with reCAPTCHA v3, set
   `VITE_APPCHECK_SITE_KEY`, redeploy, watch *App Check → Metrics* for a day, then
   click **Enforce** for Firestore and Authentication.
9. **Content-Security-Policy**: `vercel.json` enforces the safe directives and ships the full
   policy as `Content-Security-Policy-Report-Only`. Load the site, `/signin` and `/admin`, check
   the browser console for violations, fix any, then rename the header to `Content-Security-Policy`.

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
npm i --no-save @firebase/rules-unit-testing firebase-tools
npx firebase emulators:exec --only firestore "node --test tests/"
```

## Things that are not controlled by this repo
- Never commit service-account keys (`.gitignore` blocks the usual names).
- Turn on 2-step verification for the Google account that owns the Firebase project and
  for the owner's login: owner account takeover is the one thing the rules cannot stop.
- If you ever enable Cloud Storage, start from `allow read, write: if false;`.
