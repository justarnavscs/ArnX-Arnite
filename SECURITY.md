# Account setup

- Apply the SQL in `supabase/migrations/` to the intended Supabase project. It creates profiles only for confirmed email accounts, and row-level policies limit members to their own data. Only a database-assigned owner can promote or remove admins.
- Enable email/password auth and require email confirmation. Configure a production SMTP provider. Supabase’s default mailer is for development and only delivers to project team addresses.
- Set the Supabase Site URL to `https://www.arnite.me` and allow the exact redirect URLs `https://www.arnite.me/signin` and `https://www.arnite.me/reset`. Confirmation and recovery use PKCE, so users open the email link in the same browser that requested it.
- Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` on the Vercel production project and redeploy. Keep secret or service-role keys out of client builds.
- After the intended owner signs up and confirms their email, verify their UID in Supabase Authentication. With a database admin session, assign `role = 'owner'` on their row in `public.arnite_profiles` using that exact UID. There can only be one owner.
- Verify signup, email delivery, sign-in, recovery, profile editing, and role boundaries on production. Keep the previous Vercel deployment available for rollback.
