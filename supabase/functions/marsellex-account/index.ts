import { createClient } from "npm:@supabase/supabase-js@2.95.0";

const projectUrl = Deno.env.get("SUPABASE_URL")!;
const settings = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(projectUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, settings);
const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const origins = new Set(["https://marsellex.ru", "https://www.marsellex.ru"]);
const bucket = admin.storage.from("marsellex-avatars");
const maxAvatarBytes = 10_000;

class RequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function bodyBytes(request: Request, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError(400, "Пустой запрос.");
  const output = new Uint8Array(limit);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return output.subarray(0, length);
      if (length + value.length > limit) {
        await reader.cancel().catch(() => undefined);
        throw new RequestError(413, "Слишком большой файл или запрос.");
      }
      output.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

async function credentials(request: Request, route: string) {
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(await bodyBytes(request, 2048)));
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(400, "Некорректный запрос.");
  }
  const login = typeof payload?.login === "string" ? payload.login.trim().toLowerCase() : "";
  const password = payload?.password;
  if (!/^[a-z0-9_-]{3,32}$/.test(login) || typeof password !== "string" ||
      password.length < 8 || new TextEncoder().encode(password).length > 72) {
    throw new RequestError(400, "Проверьте логин и пароль. Пароль должен содержать от 8 символов и занимать до 72 байт.");
  }
  const ip = request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  const clientKey = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const { data: allowed, error } = await admin.rpc("marsellex_allow_attempt", {
    p_route: route, p_client_key: clientKey,
  });
  if (error) throw error;
  if (!allowed) throw new RequestError(429, "Слишком много попыток. Попробуйте через минуту.");
  return { login, password };
}

async function profileByLogin(login: string) {
  const { data, error } = await admin.from("marsellex_user").select("id").eq("login", login).maybeSingle();
  if (error) throw error;
  return data;
}

async function profileForToken(token: string) {
  if (!token) throw new RequestError(401, "Войдите в аккаунт.");
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new RequestError(401, "Войдите в аккаунт заново.");
  const result = await admin.from("marsellex_user").select("id,login").eq("id", data.user.id).maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) throw new RequestError(403, "Этот аккаунт не относится к MARSELLEX.");
  return result.data;
}

async function avatarUrl(id: string) {
  const { data } = await bucket.createSignedUrl(id + ".jpg", 600);
  return data?.signedUrl ?? null;
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, content-type",
  });
  if (origin && origins.has(origin)) headers.set("Access-Control-Allow-Origin", origin);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers });

  try {
    if (origin && !origins.has(origin)) throw new RequestError(403, "Источник запроса недоступен.");
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const route = new URL(request.url).pathname.split("/").pop() ?? "";
    if (request.method === "POST" && (route === "register" || route === "login")) {
      const { login, password } = await credentials(request, route);
      const profile = await profileByLogin(login);
      if (route === "register") {
        if (profile) throw new RequestError(409, "Этот логин уже занят.");
        const { data: created, error } = await admin.auth.admin.createUser({
          email: crypto.randomUUID() + "@accounts.marsellex.ru",
          password, email_confirm: true, app_metadata: { marsellex_login: login },
        });
        if (error) {
          if (await profileByLogin(login)) throw new RequestError(409, "Этот логин уже занят.");
          if (error.code === "weak_password") throw new RequestError(400, "Выберите более сложный пароль.");
          throw error;
        }
        const saved = await profileByLogin(login);
        if (!created.user || saved?.id !== created.user.id) {
          if (created.user) await admin.auth.admin.deleteUser(created.user.id);
          if (saved) throw new RequestError(409, "Этот логин уже занят.");
          throw new Error("Missing account profile");
        }
        return json({ login }, 201);
      }
      if (!profile) throw new RequestError(401, "Неверный логин или пароль.");
      const { data, error } = await admin.auth.admin.getUserById(profile.id);
      if (error || !data.user?.email) throw new RequestError(401, "Неверный логин или пароль.");
      const auth = createClient(projectUrl, anonKey, settings);
      const signIn = await auth.auth.signInWithPassword({ email: data.user.email, password });
      if (signIn.error?.status === 429) throw new RequestError(429, "Слишком много попыток. Попробуйте позже.");
      if (signIn.error || !signIn.data.session) throw new RequestError(401, "Неверный логин или пароль.");
      return json({ token: signIn.data.session.access_token, login, avatar: await avatarUrl(profile.id) });
    }

    const token = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1] ?? "";
    if (request.method === "GET" && route === "profile") {
      const profile = await profileForToken(token);
      return json({ login: profile.login, avatar: await avatarUrl(profile.id) });
    }
    if (request.method === "PUT" && route === "avatar") {
      const profile = await profileForToken(token);
      const bytes = await bodyBytes(request, maxAvatarBytes);
      if (request.headers.get("Content-Type") !== "image/jpeg" ||
          bytes.length < 5 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255 ||
          bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) {
        throw new RequestError(400, "Нужна картинка JPEG до 10 КБ.");
      }
      const { error } = await bucket.upload(profile.id + ".jpg", bytes, {
        contentType: "image/jpeg", upsert: true, cacheControl: "0",
      });
      if (error) throw error;
      return json({ login: profile.login, avatar: await avatarUrl(profile.id) });
    }
    if (request.method === "DELETE" && route === "avatar") {
      const profile = await profileForToken(token);
      const { error } = await bucket.remove([profile.id + ".jpg"]);
      if (error) throw error;
      return json({ login: profile.login, avatar: null });
    }
    if (request.method === "POST" && route === "logout") {
      await profileForToken(token);
      const { error } = await admin.auth.admin.signOut(token, "local");
      if (error) throw error;
      return json({ ok: true });
    }
    return json({ error: "Маршрут не найден." }, 404);
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    console.error("MARSELLEX request failed", error instanceof Error ? error.name : "database_or_storage");
    return json({ error: "Сервис временно недоступен. Попробуйте позже." }, 500);
  }
});
