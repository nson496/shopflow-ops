# Persistent product requirements

- RPA stays enabled for fresh installs, relaunches and upgrades. Preserve this behavior in every release. The centralized policy is `enableRpaPolicy` in `integrations/local-app-config.mjs`, covered by configuration tests.
- Enablement does not select a profile, fabricate authorization, start a job or enable a schedule. Existing shop/profile/market, hostname, authorization, Google OAuth, Sheet write and Drive access checks remain in force. Operators can stop jobs and disable the daily schedule.
- Preserve local keys, tokens, workspace data and exports when updating. Never bundle them into a public release.
