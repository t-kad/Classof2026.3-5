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
    timeline_date?: unknown;
    event?: unknown;
    body?: unknown;
    color?: unknown;
    post_id?: unknown;
    owner_token?: unknown;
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

function isPostId(value: unknown): value is string {
    return typeof value === "string"
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isOwnerToken(value: unknown): value is string {
    return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function isTimelineDate(value: unknown): value is string {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime())
        && date.toISOString().slice(0, 10) === value
        && value >= "2026-04-06"
        && value <= "2027-03-05";
}

function legacyDateForMonth(monthKey: unknown): string | null {
    if (typeof monthKey !== "string" || !allowedMonths.has(monthKey)) {
        return null;
    }
    return monthKey === "2027-03" ? "2027-03-05" : `${monthKey}-15`;
}

function isWebp(bytes: Uint8Array): boolean {
    return bytes.length >= 12
        && bytes[0] === 0x52
        && bytes[1] === 0x49
        && bytes[2] === 0x46
        && bytes[3] === 0x46
        && bytes[8] === 0x57
        && bytes[9] === 0x45
        && bytes[10] === 0x42
        && bytes[11] === 0x50;
}

async function hashFingerprint(secret: string, address: string): Promise<string> {
    const bytes = new TextEncoder().encode(`${secret}:${address}`);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
}

async function hashOwnerToken(token: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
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
    let imageFile: File | null = null;
    try {
        const contentLength = Number(request.headers.get("content-length") ?? 0);
        if (contentLength > 5 * 1024 * 1024 + 65536) {
            return jsonResponse({ error: "投稿データが大きすぎます。" }, 413, origin);
        }
        if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
            const form = await request.formData();
            const candidate = form.get("image");
            if (candidate !== null) {
                if (!(candidate instanceof File)) {
                    return jsonResponse({ error: "写真を読み取れませんでした。" }, 400, origin);
                }
                imageFile = candidate;
            }
            input = {
                kind: form.get("kind"),
                nickname: form.get("nickname"),
                month_key: form.get("month_key"),
                timeline_date: form.get("timeline_date"),
                event: form.get("event"),
                body: form.get("body"),
                color: form.get("color"),
                post_id: form.get("post_id"),
                owner_token: form.get("owner_token")
            };
        } else {
            const rawBody = await request.text();
            if (rawBody.length > 4096) {
                return jsonResponse({ error: "投稿データが大きすぎます。" }, 413, origin);
            }
            input = JSON.parse(rawBody) as PostInput;
        }
    } catch {
        return jsonResponse({ error: "投稿データを読み取れませんでした。" }, 400, origin);
    }

    let validatedAction: "report" | "delete" | null = null;
    let validatedPostId: string | null = null;
    let validatedCreatePostId: string | null = null;
    let validatedOwnerToken: string | null = null;
    let validatedKind: "memory" | "letter" | null = null;
    let validatedMonthKey: string | null = null;
    let validatedDate: string | null = null;
    let nickname = "";
    let body = "";
    let event = "";
    let color = "";

    if (input.kind === "report" || input.kind === "delete") {
        if (imageFile) {
            return jsonResponse({ error: "この操作に写真は添付できません。" }, 400, origin);
        }
        if (!isPostId(input.post_id)) {
            return jsonResponse({ error: "対象の投稿を確認できませんでした。" }, 400, origin);
        }
        validatedAction = input.kind;
        validatedPostId = input.post_id;
        if (input.kind === "delete") {
            if (!isOwnerToken(input.owner_token)) {
                return jsonResponse({ error: "投稿の削除情報を確認できませんでした。" }, 400, origin);
            }
            validatedOwnerToken = input.owner_token;
        }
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
            const date = isTimelineDate(input.timeline_date)
                ? input.timeline_date
                : legacyDateForMonth(input.month_key);
            if (!date) {
                return jsonResponse({ error: "年表の日付を選び直してください。" }, 400, origin);
            }
            if (imageFile && (imageFile.type !== "image/webp" || imageFile.size <= 0 || imageFile.size > 5 * 1024 * 1024)) {
                return jsonResponse({ error: "写真はWebP形式で5MB以下にしてください。" }, 400, origin);
            }
            validatedKind = "memory";
            validatedDate = date;
            validatedMonthKey = date.slice(0, 7);
        } else if (input.kind === "letter") {
            if (input.month_key !== null
                || (input.timeline_date !== null && input.timeline_date !== undefined)
                || event !== ""
                || imageFile) {
                return jsonResponse({ error: "投稿内容を確認してください。" }, 400, origin);
            }
            validatedKind = "letter";
        } else {
            return jsonResponse({ error: "投稿の種類を確認してください。" }, 400, origin);
        }
        if (!isPostId(input.post_id) || !isOwnerToken(input.owner_token)) {
            return jsonResponse({ error: "投稿の削除情報を作成できませんでした。再度お試しください。" }, 400, origin);
        }
        validatedCreatePostId = input.post_id;
        validatedOwnerToken = input.owner_token;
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

    if (validatedAction === "report" && validatedPostId) {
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

    if (validatedAction === "delete" && validatedPostId && validatedOwnerToken) {
        const tokenHash = await hashOwnerToken(validatedOwnerToken);
        const { data: ownership, error: ownershipError } = await client
            .from("post_owners")
            .select("token_hash")
            .eq("post_id", validatedPostId)
            .maybeSingle();
        if (ownershipError) {
            console.error("Post owner lookup failed:", ownershipError.message);
            return jsonResponse({ error: "投稿を削除できませんでした。時間をおいて再度お試しください。" }, 503, origin);
        }
        if (!ownership || ownership.token_hash !== tokenHash) {
            return jsonResponse({ error: "投稿を削除できません。削除情報が一致しないか、投稿が見つかりません。" }, 403, origin);
        }

        const { data: targetPost, error: lookupError } = await client
            .from("posts")
            .select("image_path")
            .eq("id", validatedPostId)
            .maybeSingle();
        if (lookupError) {
            console.error("Post deletion lookup failed:", lookupError.message);
            return jsonResponse({ error: "投稿を削除できませんでした。時間をおいて再度お試しください。" }, 503, origin);
        }
        if (!targetPost) {
            return jsonResponse({ error: "投稿を削除できません。削除情報が一致しないか、投稿が見つかりません。" }, 403, origin);
        }
        if (targetPost.image_path) {
            const { error: imageError } = await client.storage
                .from("memory-photos")
                .remove([targetPost.image_path]);
            if (imageError) {
                console.error("Post image deletion failed:", imageError.message);
                return jsonResponse({ error: "投稿の写真を削除できませんでした。時間をおいて再度お試しください。" }, 503, origin);
            }
        }

        const { data: deletedPost, error: deleteError } = await client
            .from("posts")
            .delete()
            .eq("id", validatedPostId)
            .select("id")
            .maybeSingle();
        if (deleteError) {
            console.error("Post deletion failed:", deleteError.message);
            return jsonResponse({ error: "投稿を削除できませんでした。時間をおいて再度お試しください。" }, 503, origin);
        }
        if (!deletedPost) {
            return jsonResponse({ error: "投稿を削除できません。削除情報が一致しないか、投稿が見つかりません。" }, 403, origin);
        }
        return jsonResponse({ deleted: true }, 200, origin);
    }

    if (!validatedKind || !validatedCreatePostId || !validatedOwnerToken) {
        return jsonResponse({ error: "投稿の種類を確認してください。" }, 400, origin);
    }

    let imagePath: string | null = null;
    if (imageFile) {
        const imageBytes = new Uint8Array(await imageFile.arrayBuffer());
        if (!isWebp(imageBytes)) {
            return jsonResponse({ error: "WebP形式の写真を選んでください。" }, 400, origin);
        }
        imagePath = `${crypto.randomUUID()}.webp`;
        const { error: uploadError } = await client.storage
            .from("memory-photos")
            .upload(imagePath, imageFile, {
                cacheControl: "31536000",
                contentType: "image/webp",
                upsert: false
            });
        if (uploadError) {
            console.error("Memory photo upload failed:", uploadError.message);
            return jsonResponse({ error: "写真を保存できませんでした。時間をおいて再度お試しください。" }, 503, origin);
        }
    }

    const { data: post, error: insertError } = await client
        .from("posts")
        .insert({
            id: validatedCreatePostId,
            kind: validatedKind,
            nickname,
            month_key: validatedMonthKey,
            timeline_date: validatedDate,
            event,
            body,
            color,
            image_path: imagePath
        })
        .select("id, kind, nickname, month_key, timeline_date, event, body, color, image_path, created_at")
        .single();

    if (insertError) {
        console.error("Post insert failed:", insertError.message);
        if (imagePath) {
            const { error: cleanupError } = await client.storage
                .from("memory-photos")
                .remove([imagePath]);
            if (cleanupError) {
                console.error("Uploaded photo cleanup failed:", cleanupError.message);
            }
        }
        return jsonResponse({ error: "投稿を保存できませんでした。時間をおいて再度お試しください。" }, 503, origin);
    }

    const { error: ownerInsertError } = await client
        .from("post_owners")
        .insert({
            post_id: validatedCreatePostId,
            token_hash: await hashOwnerToken(validatedOwnerToken)
        });
    if (ownerInsertError) {
        console.error("Post owner token insert failed:", ownerInsertError.message);
        const { error: rollbackError } = await client
            .from("posts")
            .delete()
            .eq("id", validatedCreatePostId);
        if (rollbackError) {
            console.error("Post rollback after owner token failure failed:", rollbackError.message);
        }
        if (imagePath) {
            const { error: cleanupError } = await client.storage
                .from("memory-photos")
                .remove([imagePath]);
            if (cleanupError) {
                console.error("Uploaded photo cleanup failed:", cleanupError.message);
            }
        }
        return jsonResponse({ error: "投稿の削除情報を保存できませんでした。時間をおいて再度お試しください。" }, 503, origin);
    }

    return jsonResponse({ post }, 201, origin);
});
