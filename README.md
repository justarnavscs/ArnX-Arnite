# The Studio ArnX

Portfolio of Arnav Agarwal, with Firebase sign-up / sign-in and an owner-managed admin panel.

## Run locally
```bash
cp .env.example .env   # fill in the Firebase values
npm install
npm run dev
```

## Build
```bash
npm run build     # client build + SSR prerender of the portfolio
npm run preview
```

## Structure
- `src/App.jsx` – portfolio, plus a tiny router that lazy-loads the auth area
- `src/auth/` – sign in, sign up, email verification, password reset, account, admin panel
- `src/lib/` – Firebase init and the router
- `firestore.rules` – the access-control layer (owner / admin / member)
- `vercel.json` – SPA rewrite and security headers
- `public/` – icons, manifest, service worker, SEO files

Auth routes: `/signin`, `/signup`, `/forgot`, `/account`, `/admin`.
Setup, role model and security checklist: see [SECURITY.md](SECURITY.md).
