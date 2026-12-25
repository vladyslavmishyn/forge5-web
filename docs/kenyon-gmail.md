# Connect the Forge5 sender

The server sends confirmation links, recovery links and reminders directly through Gmail. Only the organizer grants access. Participants can use any email domain. Google requires no custom Forge5 domain for this setup.

1. Sign in with the intended Kenyon account at [Google Cloud](https://console.cloud.google.com/). Select or create a dedicated project and enable the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com).
2. Configure Google Auth Platform branding and audience. Use Internal if the Kenyon organization offers it. For External testing, add the sender as a test user. Request only [gmail.send](https://developers.google.com/workspace/gmail/api/auth/scopes). Kenyon may require administrator approval. External Testing refresh tokens for this scope [expire after seven days](https://developers.google.com/identity/protocols/oauth2#expiration). Resolve publishing or internal access and authorize again before live registration.
3. Under [Clients](https://console.cloud.google.com/auth/clients), create a Desktop app. Download the JSON outside the repository. Use a trusted local computer with Node 22 or newer, a browser, and the project dependencies installed. Run from the checkout with your actual file and address.

```sh
node scripts/connect-gmail.mjs ~/Downloads/client_secret_example.json yourname@kenyon.edu
```

4. Open the printed Google URL on that computer within five minutes. Verify the account and send-only permission. The helper uses a temporary loopback callback. It saves a private .env.gmail file and refuses to overwrite it. Never share that file or the client JSON through chat or Git.
5. In [Render Environment](https://render.com/docs/configure-environment-variables), set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN and MAIL_FROM from the file. Clear SMTP_URL. Set APP_URL to the exact HTTPS origin of the intended service. Keep ADMIN_PASSWORD separate. Choose **Save only** to avoid deployment. Settings take effect on the next approved deployment.

Use a dedicated staging database and only authorized test recipients before production. Check actual inbox receipt and sign-in link origin. An Accepted entry in /admin confirms provider acceptance only. History shows the latest 200 attempts since tracking began. Message bodies, links and Google tokens are excluded. Revoke the app in Google Account permissions to stop sending and rotate credentials if exposed.
