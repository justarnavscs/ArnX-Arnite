# Arnite network moderation

Network IP enforcement is handled by the [Arnite Vercel project firewall](https://vercel.com/justarnavscs-projects/arnite/firewall/rules), not by an Arnite UI flag. The owner shortcut in Admin does not grant Vercel access. No provider token or user IP log is stored by this feature.

## Add or remove a persistent block
1. Confirm a specific source address and the reason for blocking it. If the issue is with a signed-in user, use account moderation instead. An address may represent an entire office, mobile carrier, VPN, or household. Avoid broad ranges.
2. In the project’s Firewall Rules, add an IP block and use the exact Arnite host you intend to protect. Confirm the address and host before publishing. Review existing staged changes separately; do not publish someone else’s changes.
3. Keep an authorized recovery session outside the blocked network. To reverse the action, remove only this entry and publish. Vercel Firewall Audit Log offers configuration history for emergency rollback.
4. Check that a trusted connection can still access the public homepage and sign-in. Do not use a real visitor's address for testing.

This is an indefinite block, not a permanent identity ban or an automatically expiring rule. It does not follow a person to a different IP and does not cover the Supabase Auth hostname. Auth and account moderation are separate.

[Official Vercel project IP blocking documentation](https://vercel.com/docs/vercel-firewall/vercel-waf/ip-blocking).
