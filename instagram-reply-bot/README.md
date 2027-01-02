# Yoza Instagram Comment Reply Bot

A separate Cloudflare Worker for rule-based replies to comments on your own Instagram professional account. It uses Meta's official Instagram API and Webhooks.

## Features
- Handles only `comments` webhook events for the configured Instagram account.
- Matches whole keywords/phrases against a small, editable rule list in `worker.js`.
- Ignores unmatched comments, the account's own comments, and replies to existing comments.
- Uses Cloudflare KV to avoid replying twice to the same comment.
- Verifies Meta's `X-Hub-Signature-256` webhook signature.
- Does not use browser automation, scraping, or unofficial endpoints.

## Deploy

1. Create a Cloudflare KV namespace named `yoza-instagram-comments`.
2. Copy its namespace ID into `wrangler.toml`.
3. From this folder run:
   `npx wrangler deploy`
4. In the Worker settings, add secrets:
   - `META_APP_SECRET`: App Secret from Meta Developer dashboard.
   - `META_VERIFY_TOKEN`: a long random string you create; use the same value in Meta webhook setup.
   - `IG_ACCESS_TOKEN`: Instagram User access token.
   - `IG_USER_ID`: your Instagram professional account ID.
   - `GRAPH_API_VERSION`: the currently supported Graph API version shown in Meta's documentation/dashboard (for example, the vXX.X format).

## Meta setup

1. Your Instagram account must be Professional (Business or Creator).
2. Create/configure a Meta app with Instagram API using Instagram Login.
3. Request the permissions required for comment moderation:
   - `instagram_business_basic`
   - `instagram_business_manage_comments`
4. Configure Instagram Webhooks and subscribe to the `comments` field.
5. Set the callback URL to:
   `https://yoza-instagram-replies.<your-workers-subdomain>.workers.dev/webhook`
6. Set the Verify Token to the exact `META_VERIFY_TOKEN` secret.
7. Complete the webhook verification and authorize your Instagram professional account.
8. For your own account during development, use the access level and app mode permitted by Meta. Public use or accounts outside your own may require App Review and Advanced Access.

## Edit reply rules

Edit the `RULES` array near the top of `worker.js`. Each rule has:
- `keywords`: words/phrases matched as whole terms (case-insensitive).
- `reply`: the exact reply posted.

First matching rule wins. Unmatched comments receive no reply. Avoid broad keywords that could match unrelated comments.

## Test safely

First test with a small set of comments on a post you control. Confirm webhook delivery and API permissions before enabling it on posts with more activity. Meta can still apply rate limits or platform restrictions; official API use does not guarantee zero restrictions.
