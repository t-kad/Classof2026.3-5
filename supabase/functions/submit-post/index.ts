import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const allowedColors = new Set([
    "#b9dbe0", "#c5dbb4", "#f5dda0", "#f0b5a1",
    "#d0c4e3", "#a9c5df", "#f0c5d0", "#f1efe8"
]);
const allowedMonths = new Set([
    "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09",
    "2026-10", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03"
]);

type PostInput = {
    kind?: unknown;
    nickname?: unknown;
    month_key?: unknown;
    event?: unknown;
    body?: unknown;
    color?: unknown;
    post_id?: unknown;
};

function jsonResponse(body: unknown, status: number, origin: string) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
            "Access-Control-Allow-Methods": "POST, OPTIONS",
            "Content-Type": "application/json",
            "Vary": "Origin"
        }
    });
}

function isNonEmptyText(value: unknown, maxLength: number): value is string {
    return typeof value === "string"
        && value === value.trim()
        && value.length > 0
        && value.length <= maxLength;
}

async function hashFingerprint(secret: string, address: string): Promise<string> {
    const bytes = new TextEncoder().encode(`${secret}:${address}`);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
}

function getServerApiKey(): string {
    const secretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
    if (secretKeys) {
        try {
            const keys = JSON.parse(secretKeys) as Record<string, unknown>;
            if (typeof keys.default === "string" && keys.default) {
                return keys.default;
            }
        } catch {
            console.error("Could not parse SUPABASE_SECRET_KEYS.");
        }
    }
    return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
}

Deno.serve(async (request) => {
    const origin = request.headers.get("origin") ?? "";
    const allowedOrigins = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);

    if (!origin || !allowedOrigins.includes(origin)) {
        return jsonResponse({ error: "This site is not allowed to submit posts." }, 403, origin);
    }

    if (request.method === "OPTIONS") {
        return jsonResponse({}, 200, origin);
    }
    if (request.method !== "POST") {
        return jsonResponse({ error: "Method not allowed." }, 405, origin);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serverApiKey = getServerApiKey();
    const publicApiKey = Deno.env.get("PUBLIC_API_KEY");
    const rateLimitSecret = Deno.env.get("RATE_LIMIT_SECRET");
    if (!supabaseUrl || !serverApiKey || !publicApiKey || !rateLimitSecret || rateLimitSecret.length < 32) {
        console.error("Required submit-post function secrets are missing.");
        return jsonResponse({ error: "投稿サービスの設定が完了していません。" }, 503, origin);
    }
    if (request.headers.get("apikey") !== publicApiKey) {
        return jsonResponse({ error: "Invalid API key." }, 401, origin);
    }

    let input: PostInput;
    try {
        const rawBody = await request.text();
        if (rawBody.length > 4096) {
            return jsonResponse({ error: "投稿データが大きすぎます。" }, 413, origin);
        }
        input = JSON.parse(rawBody) as PostInput;
    } catch {
        return jsonResponse({ error: "投稿データを読み取れませんでした。" }, 400, origin);
    }

    let validatedPostId: string | null = null;
    let validatedKind: "memory" | "letter" | null = null;
    let validatedMonthKey: string | null = null;
    let nickname = "";
    let body = "";
    let event = "";
    let color = "";

    if (input.kind === "report") {
        if (typeof input.post_id !== "string"
            || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.post_id)) {
            return jsonResponse({ error: "通報する投稿を確認できませんでした。" }, 400, origin);
        }
        validatedPostId = input.post_id;
    } else {
        nickname = typeof input.nickname === "string" ? input.nickname.trim() : "";
        body = typeof input.body === "string" ? input.body.trim() : "";
        if (typeof input.event !== "string") {
            return jsonResponse({ error: "投稿内容を確認してください。" }, 400, origin);
        }
        event = input.event.trim();
        color = typeof input.color === "string" ? input.color : "";

        if (!isNonEmptyText(nickname, 20)
            || !isNonEmptyText(body, 240)
            || !allowedColors.has(color)
            || event.length > 120) {
            return jsonResponse({ error: "入力内容を確認してください。" }, 400, origin);
        }

        if (input.kind === "memory") {
            if (typeof input.month_key !== "string" || !allowedMonths.has(input.month_key)) {
                return jsonResponse({ error: "月を選び直してください。" }, 400, origin);
            }
            validatedKind = "memory";
            validatedMonthKey = input.month_key;
        } else if (input.kind === "letter") {
            if (input.month_key !== null || event !== "") {
                return jsonResponse({ error: "投稿内容を確認してください。" }, 400, origin);
            }
            validatedKind = "letter";
        } else {
            return jsonResponse({ error: "投稿の種類を確認してください。" }, 400, origin);
        }
    }

    const address = request.headers.get("cf-connecting-ip")
        ?? request.headers.get("x-forwarded-for")?.split(",")[0].trim();
    if (!address) {
        return jsonResponse({ error: "投稿元を確認できませんでした。時間をおいて再度お試しください。" }, 503, origin);
    }

    const client = createClient(supabaseUrl, serverApiKey, {
        auth: { autoRefreshToken: false, persistSession: false }
    });
    const fingerprint = await hashFingerprint(rateLimitSecret, address);
    const { data: permitted, error: limitError } = await client.rpc("consume_post_limit", {
        p_fingerprint: fingerprint
    });
    if (limitError) {
        console.error("Post rate limit check failed:", limitError.message);
        return jsonResponse({ error: "投稿を受け付けられませんでした。時間をおいて再度お試しください。" }, 503, origin);
    }
    if (!permitted) {
        return jsonResponse({ error: "短時間に投稿できる回数を超えました。少し待ってからお試しください。" }, 429, origin);
    }

    if (validatedPostId) {
        const { data: targetPost, error: lookupError } = await client
            .from("posts")
            .select("id")
            .eq("id", validatedPostId)
            .maybeSingle();
        if (lookupError) {
            console.error("Reported post lookup failed:", lookupError.message);
            return jsonResponse({ error: "通報を受け付けられませんでした。時間をおいて再度お試しください。" }, 503, origin);
        }
        if (!targetPost) {
            return jsonResponse({ error: "通報対象の投稿が見つかりませんでした。" }, 404, origin);
        }

        const { error: reportError } = await client
            .from("post_reports")
            .insert({ post_id: validatedPostId });
        if (reportError) {
            console.error("Post report insert failed:", reportError.message);
            return jsonResponse({ error: "通報を保存できませんでした。時間をおいて再度お試しください。" }, 503, origin);
        }
        return jsonResponse({ reported: true }, 201, origin);
    }

    if (!validatedKind) {
        return jsonResponse({ error: "投稿の種類を確認してください。" }, 400, origin);
    }

    const { data: post, error: insertError } = await client
        .from("posts")
        .insert({
            kind: validatedKind,
            nickname,
            month_key: validatedMonthKey,
            event,
            body,
            color
        })
        .select("id, kind, nickname, month_key, event, body, color, created_at")
        .single();

    if (insertError) {
        console.error("Post insert failed:", insertError.message);
        return jsonResponse({ error: "投稿を保存できませんでした。時間をおいて再度お試しください。" }, 503, origin);
    }

    return jsonResponse({ post }, 201, origin);
});
