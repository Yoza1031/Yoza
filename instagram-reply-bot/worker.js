const RULES = [
  { keywords: ["beautiful", "amazing", "love this", "so good"], reply: "Thank you so much! ❤️" },
  { keywords: ["art", "drawing", "artwork"], reply: "Thank you! More art coming soon! ✨" },
  { keywords: ["tutorial", "process", "speedpaint"], reply: "Thanks for asking! I might share my process sometime! 🎨" },
  { keywords: ["price", "commission", "commissions"], reply: "Thanks for your interest! Please DM me on Instagram for commission details." },
  { keywords: ["hi", "hello", "hey"], reply: "Hey! Thanks for stopping by! :D" }
];

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});

function hexToBytes(hex) {
  if (!/^[a-f0-9]{64}$/i.test(hex)) return null;
  return Uint8Array.from(hex.match(/.{2}/g), byte => parseInt(byte, 16));
}

async function verifySignature(rawBody, signatureHeader, appSecret) {
  if (!signatureHeader?.startsWith("sha256=") || !appSecret) return false;
  const signature = hexToBytes(signatureHeader.slice(7));
  if (!signature) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(appSecret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
  );
  return crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(rawBody));
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findReply(comment) {
  const text = String(comment || "").toLowerCase().trim();
  if (!text) return null;

  for (const rule of RULES) {
    for (const keyword of rule.keywords) {
      const escaped = escapeRegex(keyword.toLowerCase().trim());
      const pattern = new RegExp("(^|[^a-z0-9])" + escaped + "([^a-z0-9]|$)", "i");
      if (pattern.test(text)) return rule.reply;
    }
  }
  return null;
}

async function replyToComment(commentId, message, env) {
  if (!env.GRAPH_API_VERSION || !env.IG_ACCESS_TOKEN) {
    throw new Error("Missing GRAPH_API_VERSION or IG_ACCESS_TOKEN secret.");
  }

  const endpoint = "https://graph.instagram.com/" +
    encodeURIComponent(env.GRAPH_API_VERSION) + "/" +
    encodeURIComponent(commentId) + "/replies";

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + env.IG_ACCESS_TOKEN,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ message })
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("Meta reply failed:", response.status, JSON.stringify(result));
    throw new Error("Meta API returned HTTP " + response.status);
  }
  return result;
}

async function processWebhook(payload, env) {
  for (const entry of payload.entry || []) {
    // Only process events for the configured Instagram professional account.
    if (String(entry.id) !== String(env.IG_USER_ID)) continue;

    for (const change of entry.changes || []) {
      if (change.field !== "comments") continue;
      const value = change.value || {};
      const commentId = String(value.id || "");
      const commentText = String(value.text || "");
      const authorId = String(value.from?.id || "");

      if (!commentId || !commentText) continue;
      // Ignore the account's own comments and replies to existing comments.
      if (authorId && authorId === String(env.IG_USER_ID)) continue;
      if (value.parent_id) continue;

      const message = findReply(commentText);
      if (!message) continue;

      const key = "replied:" + commentId;
      if (await env.COMMENTS_KV.get(key)) continue;

      // Claim the comment before sending so webhook retries don't double-reply.
      await env.COMMENTS_KV.put(key, "pending", { expirationTtl: 172800 });
      try {
        const result = await replyToComment(commentId, message, env);
        await env.COMMENTS_KV.put(key, JSON.stringify({
          status: "sent",
          replyId: result.id || null,
          at: new Date().toISOString()
        }), { expirationTtl: 2592000 });
      } catch (error) {
        await env.COMMENTS_KV.delete(key);
        throw error;
      }
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname !== "/webhook") return json({ error: "Not found" }, 404);

    // Meta's one-time webhook subscription verification.
    if (request.method === "GET") {
      const mode = url.searchParams.get("hub.mode");
      const token = url.searchParams.get("hub.verify_token");
      const challenge = url.searchParams.get("hub.challenge");

      if (mode === "subscribe" && token && token === env.META_VERIFY_TOKEN && challenge) {
        return new Response(challenge, { status: 200, headers: { "content-type": "text/plain" } });
      }
      return json({ error: "Webhook verification failed" }, 403);
    }

    if (request.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    const rawBody = await request.text();
    const valid = await verifySignature(
      rawBody,
      request.headers.get("X-Hub-Signature-256"),
      env.META_APP_SECRET
    );
    if (!valid) return json({ error: "Invalid webhook signature" }, 401);

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }

    if (payload.object !== "instagram") return json({ received: true });

    try {
      await processWebhook(payload, env);
      return json({ received: true });
    } catch (error) {
      console.error("Webhook processing error:", error.message);
      return json({ error: "Processing failed; Meta may retry the webhook." }, 500);
    }
  }
};
