# Cloudflare Worker quick setup

1. Install Wrangler (`npm i -g wrangler`) and run `wrangler login`.
2. From this folder run `wrangler deploy`.
3. Add the Worker secrets listed in the project root README. The required names are `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_IDS`, `TELEGRAM_WEBHOOK_SECRET`, and `PUBLIC_SITE_URL`.
4. Update the `workerUrl` property in `assets/js/config.js` to the deployed `workers.dev` URL, then re-upload the config to the static website.
5. Register the Telegram webhook using the Worker URL `/telegram/webhook` and the same secret token.

Never put service-role/secret keys, Telegram bot token, or webhook secret in `assets/js/config.js`, HTML, GitHub Pages, or InfinityFree `htdocs`.
