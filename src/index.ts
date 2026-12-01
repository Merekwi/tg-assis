import Fastify from "fastify";
import postgres from "postgres";
import { createHmac, timingSafeEqual } from "node:crypto";

type TgUser = { id: number; is_bot?: boolean; first_name?: string };
type TgChat = { id: number; type: string; title?: string };
type TgMessage = {
  message_id: number; date: number; chat: TgChat; from?: TgUser;
  text?: string; caption?: string; business_connection_id?: string;
};
type BusinessConnection = {
  id: string; user: TgUser; user_chat_id?: number; is_enabled: boolean;
};
type Update = {
  update_id: number;
  business_connection?: BusinessConnection;
  business_message?: TgMessage;
  edited_business_message?: TgMessage;
  message?: TgMessage;
};

const botToken = process.env.TELEGRAM_BOT_TOKEN || "";
const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET || (botToken ? createHmac("sha256", botToken).update("tg-assis:telegram-webhook:v1").digest("hex") : "");
const openRouterKey = process.env.OPENROUTER_API_KEY || "";
const model = process.env.OPENROUTER_MODEL || "openai/gpt-4o-mini";
const miniAppUrl = process.env.MINI_APP_URL || "https://merekwi.github.io/tg-assis/";
const functionHostSuffix = process.env.NEON_FUNCTION_HOST_SUFFIX || "";
const functionBranchId = process.env.NEON_BRANCH_ID || "";
const functionBaseUrl = process.env.PUBLIC_BASE_URL || (functionBranchId && functionHostSuffix ? "https://" + functionBranchId + "-tgassis" + functionHostSuffix : "");
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("Neon did not inject DATABASE_URL for this function.");
const sql = postgres(databaseUrl, { max: 5, idle_timeout: 20, connect_timeout: 10 });
const app = Fastify({ logger: true, bodyLimit: 1024 * 1024 });

const miniAppOrigin = "https://merekwi.github.io";
app.addHook("onRequest", async (request, reply) => {
  const origin = request.headers.origin;
  if (origin === miniAppOrigin) {
    reply.header("Access-Control-Allow-Origin", miniAppOrigin);
    reply.header("Vary", "Origin");
    reply.header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
    reply.header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Setup-Secret");
  }
});
app.options("/*", async (request, reply) => {
  const origin = request.headers.origin;
  if (origin !== miniAppOrigin) return reply.code(403).send({ error: "Origin not allowed" });
  return reply.code(204).send();
});


async function telegram<T>(method: string, payload: Record<string, unknown>): Promise<T> {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload)
  });
  const data = await response.json() as { ok: boolean; result: T; description?: string };
  if (!response.ok || !data.ok) throw new Error(data.description || `Telegram API error: ${method}`);
  return data.result;
}

async function ensureUser(telegramUserId: number) {
  const [user] = await sql`
    insert into app_users (telegram_user_id) values (${telegramUserId})
    on conflict (telegram_user_id) do update set telegram_user_id = excluded.telegram_user_id
    returning id, telegram_user_id
  `;
  return user;
}

async function handleBusinessConnection(connection: BusinessConnection) {
  const user = await ensureUser(connection.user.id);
  await sql`
    insert into business_connections (id, user_id, is_enabled, user_chat_id)
    values (${connection.id}, ${user.id}, ${connection.is_enabled}, ${connection.user_chat_id ?? null})
    on conflict (id) do update set
      is_enabled = excluded.is_enabled,
      user_chat_id = excluded.user_chat_id,
      updated_at = now()
  `;
}

async function getProfile(userId: string) {
  const [profile] = await sql`
    select * from assistant_profiles where user_id = ${userId}
    order by created_at asc limit 1
  `;
  if (profile) return profile;
  const [created] = await sql`
    insert into assistant_profiles (user_id) values (${userId}) returning *
  `;
  return created;
}


async function getChatProfile(userId: string, chatId: number) {
  const base = await getProfile(userId);
  const [custom] = await sql`select * from chat_ai_profiles where user_id = ${userId} and chat_id = ${chatId}`;
  return custom ? { ...base, ...custom, enabled: custom.enabled && base.enabled } : base;
}
function verifyMiniApp(initData: string) {
  if (!botToken) throw new Error("Telegram bot token is not configured on the backend.");
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) throw new Error("Missing initData hash");
  params.delete("hash");
  const check = [...params.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${k}=${v}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const actual = createHmac("sha256", secret).update(check).digest("hex");
  const a=Buffer.from(actual,"hex"), b=Buffer.from(hash,"hex");
  if(a.length!==b.length || !timingSafeEqual(a,b)) throw new Error("Invalid initData signature");
  const authDate=Number(params.get("auth_date")||0);
  if(!authDate || Math.abs(Date.now()/1000-authDate)>86400) throw new Error("Expired initData");
  const raw=params.get("user"); if(!raw) throw new Error("Missing Telegram user");
  const user=JSON.parse(raw); if(!Number.isSafeInteger(user.id)) throw new Error("Invalid Telegram user");
  return user;
}
async function miniAppUser(request:any) {
  const auth=String(request.headers.authorization||"");
  if(!auth.startsWith("tma ")) throw new Error("Telegram authorization required");
  return ensureUser(verifyMiniApp(auth.slice(4)).id);
}
function needsApproval(text: string, profile: any): string | null {
  if (profile.autonomy === "manual") return "Включён ручной режим";
  const patterns: [RegExp, string][] = [
    [/\b(перевед|оплат|заплат|деньг|карт|сч[её]т|купить|продать|крипт)\w*/i, "Финансовое действие"],
    [/\b(адрес|паспорт|парол|код подтвержден|номер карты|документ|геолокац)\w*/i, "Персональные или чувствительные данные"],
    [/\b(встретимся|приходи|приезжай|забронируй|закажи|подтверждаю|согласен на)\b/i, "Обязательство или договорённость"],
    [/\b(врач|диагноз|лекарств|юрист|суд|увольня|уволиться)\w*/i, "Чувствительная тема"],
    [/(срочно|немедленно).{0,35}(отправ|перев|оплат|скажи|подтвер)/i, "Потенциально рискованная просьба"]
  ];
  for (const [pattern, reason] of patterns) if (pattern.test(text)) return reason;
  if (profile.autonomy === "mixed" && text.length > 1200) return "Необычно длинное или сложное сообщение";
  return null;
}

async function generateReply(userId: string, chatId: number, incoming: string, profile: any): Promise<string> {
  if (!openRouterKey) throw new Error("OpenRouter API key is not configured on the backend.");
  const history = await sql`
    select direction, body from messages
    where user_id = ${userId} and chat_id = ${chatId}
    order by created_at desc limit 16
  `;
  const [memory] = await sql`
    select summary from chat_memories where user_id = ${userId} and chat_id = ${chatId}
  `;
  const messages = [
    {
      role: "system",
      content: [
        "Ты AI-ассистент, который помогает владельцу аккаунта вести уважительные и естественные диалоги.",
        "Не выдавай себя за человека. Если собеседник спрашивает, кто отвечает, честно сообщи, что это AI-ассистент.",
        "Не манипулируй, не выдумывай факты о владельце и не дави на собеседника.",
        "Не обещай встреч, платежей, покупок, передачи данных или иных действий от имени владельца.",
        "Если информации недостаточно, задай короткий уточняющий вопрос.",
        `Имя ИИ-персонажа: ${profile.name || "Ассистент"}. Роль и контекст: ${profile.persona || "Не задано"}.`,
        `Язык: ${profile.language}. Тема: ${profile.topic}. Цель: ${profile.goal}.`,
        `Характер: ${profile.personality}. Стиль: ${profile.style}.`,
        memory?.summary ? `Память о собеседнике (проверяй её по истории, не считай безусловной истиной): ${memory.summary}` : ""
      ].filter(Boolean).join("\n")
    },
    ...history.reverse().map((m: any) => ({
      role: m.direction === "incoming" ? "user" : "assistant",
      content: m.body
    })),
  ];

  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${openRouterKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": process.env.PUBLIC_BASE_URL || "https://localhost",
      "X-Title": "TG Assis"
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.75,
      max_tokens: 350
    })
  });
  if (!response.ok) {
    const detail = await response.text();
    app.log.error({ status: response.status, detail }, "OpenRouter request failed");
    throw new Error("AI provider request failed");
  }
  const data = await response.json() as { choices?: { message?: { content?: string } }[] };
  const result = data.choices?.[0]?.message?.content?.trim();
  if (!result) throw new Error("OpenRouter returned an empty response");
  return result.slice(0, 4000);
}

async function refreshChatMemory(userId: string, chatId: number): Promise<void> {
  if (!openRouterKey) return;
  try {
    const [memory] = await sql`
      select summary, last_message_id from chat_memories
      where user_id = ${userId} and chat_id = ${chatId}
    `;
    const checkpoint = memory?.last_message_id ?? 0;
    const batch = await sql`
      select id, direction, body from messages
      where user_id = ${userId} and chat_id = ${chatId} and id > ${checkpoint}
      order by id asc limit 80
    `;
    if (batch.length < 12) return;
    const transcript = batch.map((m: any) =>
      (m.direction === 'incoming' ? 'Собеседник: ' : 'Ассистент: ') + String(m.body).slice(0, 1600)
    ).join('\\n');
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + openRouterKey,
        'Content-Type': 'application/json',
        'HTTP-Referer': process.env.PUBLIC_BASE_URL || 'https://localhost',
        'X-Title': 'TG Assis Memory'
      },
      body: JSON.stringify({
        model, temperature: 0.2, max_tokens: 260,
        messages: [
          { role: 'system', content: 'Обнови краткую долговременную память об одном диалоге. Сохраняй только устойчивые факты, интересы, предпочтения и незавершённые темы, прямо подтверждённые сообщениями. Не выдумывай. Не сохраняй пароли, коды, платёжные реквизиты, медицинские сведения, точные адреса или иные чувствительные данные. При противоречии предпочитай последнее прямое уточнение. Верни резюме на русском языке не длиннее 160 слов, без вступления.' },
          { role: 'user', content: JSON.stringify({ previous_memory: memory?.summary || '', new_messages: transcript }) }
        ]
      })
    });
    if (!response.ok) throw new Error('Memory provider returned ' + response.status);
    const data = await response.json() as { choices?: { message?: { content?: string } }[] };
    const summary = data.choices?.[0]?.message?.content?.trim().slice(0, 4500);
    if (!summary) return;
    await sql`
      insert into chat_memories (user_id, chat_id, summary, last_message_id)
      values (${userId}, ${chatId}, ${summary}, ${batch[batch.length - 1].id})
      on conflict (user_id, chat_id) do update set
        summary = excluded.summary, last_message_id = excluded.last_message_id, updated_at = now()
    `;
  } catch (error) {
    app.log.warn({ error, chatId }, 'Could not refresh chat memory');
  }
}

async function notifyOwner(ownerChatId: number, text: string) {
  await telegram("sendMessage", { chat_id: ownerChatId, text, disable_web_page_preview: true });
}

async function handleBusinessMessage(message: TgMessage) {
  const connectionId = message.business_connection_id;
  const incoming = message.text || message.caption;
  if (!connectionId || !incoming?.trim() || !message.from || message.from.is_bot) return;

  const [connection] = await sql`
    select bc.*, u.telegram_user_id
    from business_connections bc join app_users u on u.id = bc.user_id
    where bc.id = ${connectionId} and bc.is_enabled = true
  `;
  if (!connection) return;

  // Ignore messages authored by the connected account owner.
  if (message.from.id === Number(connection.telegram_user_id)) return;

  const [chat] = await sql`
    insert into chat_settings (user_id, business_connection_id, chat_id, chat_title)
    values (${connection.user_id}, ${connectionId}, ${message.chat.id}, ${message.chat.title ?? null})
    on conflict (business_connection_id, chat_id) do update set last_message_at = now(), chat_title = excluded.chat_title
    returning *
  `;
  if (!chat?.enabled) return;

  await sql`
    insert into messages (user_id, business_connection_id, chat_id, telegram_message_id, direction, body)
    values (${connection.user_id}, ${connectionId}, ${message.chat.id}, ${message.message_id}, 'incoming', ${incoming})
  `;

  const profile = await getChatProfile(connection.user_id, message.chat.id);
  if (!profile.enabled) return;
  await refreshChatMemory(connection.user_id, message.chat.id);

  const reply = await generateReply(connection.user_id, message.chat.id, incoming, profile);
  const reason = chat.approval_required ? "Для этого чата включено подтверждение" : needsApproval(incoming, profile);
  if (reason) {
    const [pending] = await sql`
      insert into pending_approvals (user_id, business_connection_id, chat_id, proposed_text, reason)
      values (${connection.user_id}, ${connectionId}, ${message.chat.id}, ${reply}, ${reason})
      returning id
    `;
    await notifyOwner(Number(connection.telegram_user_id),
      `📝 Нужна проверка ответа\nЧат: ${message.chat.id}\nПричина: ${reason}\n\nПредложение:\n${reply}\n\nПодтвердить: /approve_${pending.id}\nОтклонить: /reject_${pending.id}`);
    return;
  }

  await telegram("sendMessage", {
    chat_id: message.chat.id,
    business_connection_id: connectionId,
    text: reply,
    reply_parameters: { message_id: message.message_id }
  });
  await sql`
    insert into messages (user_id, business_connection_id, chat_id, direction, body)
    values (${connection.user_id}, ${connectionId}, ${message.chat.id}, 'outgoing', ${reply})
  `;
}

async function handleRegularMessage(message: TgMessage) {
  const incoming = message.text || message.caption;
  if (!incoming?.trim() || !message.from || message.from.is_bot || incoming.startsWith("/")) return;

  let ownerTelegramId: number | null = null;
  let destinationChatId = message.chat.id;

  if (message.chat.type === "private") {
    ownerTelegramId = message.from.id;
    const directOwner = await ensureUser(ownerTelegramId);
    const privateTitle = (message.from.first_name || "Личный чат") + " · TG Assis";
    await sql`
      insert into bot_chats (owner_user_id, chat_id, chat_title, chat_type, enabled)
      values (${directOwner.id}, ${message.chat.id}, ${privateTitle}, 'private', true)
      on conflict (chat_id) do update set
        owner_user_id = excluded.owner_user_id,
        chat_title = excluded.chat_title,
        chat_type = 'private',
        enabled = true,
        updated_at = now()
    `;
  } else if (message.chat.type === "group" || message.chat.type === "supergroup") {
    const [bound] = await sql`
      select u.telegram_user_id, bc.owner_user_id
      from bot_chats bc
      join app_users u on u.id = bc.owner_user_id
      where bc.chat_id = ${message.chat.id} and bc.enabled = true
    `;
    if (!bound) return;
    ownerTelegramId = Number(bound.telegram_user_id);
  } else {
    return;
  }

  const owner = await ensureUser(ownerTelegramId);
  const profile = await getChatProfile(owner.id, destinationChatId);
  if (!profile.enabled) return;

  await sql`
    insert into messages (user_id, chat_id, telegram_message_id, direction, body)
    values (${owner.id}, ${destinationChatId}, ${message.message_id}, 'incoming', ${incoming})
  `;
  await refreshChatMemory(owner.id, destinationChatId);

  const reply = await generateReply(owner.id, destinationChatId, incoming, profile);
  const reason = needsApproval(incoming, profile);
  if (reason) {
    const [pending] = await sql`
      insert into pending_approvals (user_id, chat_id, proposed_text, reason)
      values (${owner.id}, ${destinationChatId}, ${reply}, ${reason})
      returning id
    `;
    await notifyOwner(ownerTelegramId,
      `📝 Нужна проверка ответа\nЧат: ${destinationChatId}\nПричина: ${reason}\n\nПредложение:\n${reply}\n\nПодтвердить: /approve_${pending.id}\nОтклонить: /reject_${pending.id}`);
    return;
  }

  await telegram("sendMessage", {
    chat_id: destinationChatId,
    text: reply,
    reply_parameters: { message_id: message.message_id }
  });
  await sql`
    insert into messages (user_id, chat_id, direction, body)
    values (${owner.id}, ${destinationChatId}, 'outgoing', ${reply})
  `;
}

async function handleOwnerCommand(message: TgMessage) {
  const text = message.text || "";
  const fromId = message.from?.id;
  if (!fromId || !text.startsWith("/")) return;
  if (/^\/bind(?:@\w+)?$/i.test(text) && (message.chat.type === "group" || message.chat.type === "supergroup")) {
    const owner = await ensureUser(fromId);
    await sql`
      insert into bot_chats (owner_user_id, chat_id, chat_title, chat_type, enabled)
      values (${owner.id}, ${message.chat.id}, ${message.chat.title ?? null}, 'group', true)
      on conflict (chat_id) do update set
        owner_user_id = excluded.owner_user_id,
        chat_title = excluded.chat_title,
        chat_type = 'group',
        enabled = true,
        updated_at = now()
    `;
    await telegram("sendMessage", { chat_id: message.chat.id, text: "Эта группа подключена к вашему AI-ассистенту. Он будет отвечать на новые текстовые сообщения." });
    return;
  }
  if (text === "/start" || text === "/help") {
    const user = await ensureUser(fromId);
    await telegram("sendMessage", {
      chat_id: fromId,
      text: "TG Assis готов. Открой панель управления, чтобы подключить чаты и настроить отдельного ИИ-персонажа для каждого из них.\\n\\nДля групп добавь бота и отправь /bind.\\n/status — состояние\\n/pause — выключить\\n/resume — включить.",
      reply_markup: { inline_keyboard: [[{ text: "Открыть TG Assis", web_app: { url: miniAppUrl } }]] }
    });
    return;
  }
  const [user] = await sql`select id from app_users where telegram_user_id = ${fromId}`;
  if (!user) return;
  if (text === "/status") {
    const [profile] = await sql`select * from assistant_profiles where user_id = ${user.id} order by created_at asc limit 1`;
    const [connections] = await sql`select count(*)::int as count from business_connections where user_id = ${user.id} and is_enabled = true`;
    await notifyOwner(fromId, `Ассистент: ${profile?.enabled ? "включён" : "выключен"}\nРежим: ${profile?.autonomy || "не настроен"}\nПодключений: ${connections?.count || 0}`);
    return;
  }
  if (text === "/pause" || text === "/resume") {
    const enabled = text === "/resume";
    await sql`
      insert into assistant_profiles (user_id, enabled)
      values (${user.id}, ${enabled})
      on conflict do nothing
    `;
    await sql`update assistant_profiles set enabled = ${enabled}, updated_at = now() where user_id = ${user.id}`;
    await notifyOwner(fromId, enabled ? "Ассистент включён." : "Ассистент приостановлен.");
    return;
  }

  const approve = text.match(/^\/(approve|reject)_([0-9a-f-]{36})$/i);
  if (approve) {
    const [, action, id] = approve;
    const [pending] = await sql`
      select * from pending_approvals where id = ${id} and user_id = ${user.id} and status = 'pending'
    `;
    if (!pending) return notifyOwner(fromId, "Заявка не найдена или уже обработана.");
    if (action === "approve") {
      const payload: Record<string, unknown> = {
        chat_id: pending.chat_id,
        text: pending.proposed_text
      };
      if (pending.business_connection_id) payload.business_connection_id = pending.business_connection_id;
      await telegram("sendMessage", payload);
      await sql`
        insert into messages (user_id, business_connection_id, chat_id, direction, body)
        values (${user.id}, ${pending.business_connection_id}, ${pending.chat_id}, 'outgoing', ${pending.proposed_text})
      `;
    }
    await sql`update pending_approvals set status = ${action === "approve" ? "approved" : "rejected"}, resolved_at = now() where id = ${id}`;
    await notifyOwner(fromId, action === "approve" ? "Ответ отправлен." : "Ответ отклонён.");
  }
}

app.get("/health", async () => ({ ok: true, service: "tg-assis", runtime: "neon-functions" }));

app.post("/admin/register-webhook", async (request: any, reply) => {
  const supplied = String(request.headers["x-setup-secret"] || "");
  if (!webhookSecret || !botToken) return reply.code(503).send({ error: "Telegram secrets are not configured." });
  const a = Buffer.from(supplied);
  const b = Buffer.from(webhookSecret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return reply.code(401).send({ error: "Unauthorized" });
  const host = String(request.headers["x-forwarded-host"] || request.headers.host || "");
  const proto = String(request.headers["x-forwarded-proto"] || "https");
  const webhookUrl = `${proto.split(",")[0]}://${host.split(",")[0]}/webhook/telegram`;
  await telegram("setWebhook", {
    url: webhookUrl,
    secret_token: webhookSecret,
    allowed_updates: ["message", "business_connection", "business_message", "edited_business_message"]
  });
  await telegram("setChatMenuButton", {
    menu_button: { type: "web_app", text: "Открыть TG Assis", web_app: { url: miniAppUrl } }
  });
  return { ok: true, webhook_url: webhookUrl, mini_app_url: miniAppUrl, menu_button: "set" };
});

app.get("/app", async (_request, reply) => reply.type("text/html; charset=utf-8").send(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script src="https://telegram.org/js/telegram-web-app.js"></script><title>TG Assis</title><style>
:root{color-scheme:dark;--bg:#10131d;--panel:#1b2230;--line:#30394a;--text:#f4f6fb;--muted:#9ba8bd;--accent:#8b7cff}*{box-sizing:border-box}body{margin:0;padding:22px 16px 40px;background:radial-gradient(at 90% 0%,#302750,transparent 40%),var(--bg);color:var(--text);font:15px system-ui;max-width:720px;margin:auto}.brand{font-size:24px;font-weight:850;margin-bottom:22px}.brand span{color:var(--accent)}.hero,.item,.editor{background:var(--panel);border:1px solid var(--line);border-radius:18px;padding:17px;margin:12px 0}.hero{background:linear-gradient(130deg,#292349,#1b2230);border-color:#49406f}.muted,small{color:var(--muted)}button,.item{font:inherit;color:var(--text)}.item{width:100%;text-align:left;display:block}.field{margin:14px 0}.field label{display:block;color:var(--muted);font-size:11px;font-weight:750;margin-bottom:6px}.field input,.field textarea,.field select{width:100%;padding:12px;border:1px solid var(--line);border-radius:11px;background:#111722;color:var(--text);font:inherit}.field textarea{min-height:75px}.primary{width:100%;padding:14px;border:0;border-radius:12px;background:var(--accent);color:white;font-weight:800}.hidden{display:none}.back{background:none;border:0;color:#c9c1ff;padding:0}.status{color:var(--muted);font-size:12px;text-align:center;margin:12px}
</style></head><body><div class="brand">TG <span>Assis</span></div><div id="home"><div class="hero"><b>Каждому чату свой характер.</b><p class="muted">Выбери чат и настрой отдельного ИИ-персонажа, его стиль, язык и цель общения.</p></div><h3>Подключённые чаты</h3><div id="chats"></div><div id="status" class="status"></div></div><div id="edit" class="hidden"><button class="back" id="back">← Все чаты</button><h2 id="title"></h2>
<div class="field"><label>ИМЯ ПЕРСОНАЖА</label><input id="name" placeholder="Например, Алекс"></div><div class="field"><label>РОЛЬ И КОНТЕКСТ</label><textarea id="persona" placeholder="Кем является персонаж, что ему важно знать"></textarea></div><div class="field"><label>ТЕМА</label><input id="topic"></div><div class="field"><label>ЦЕЛЬ РАЗГОВОРА</label><textarea id="goal"></textarea></div><div class="field"><label>ХАРАКТЕР</label><textarea id="personality"></textarea></div><div class="field"><label>СТИЛЬ</label><input id="style"></div><div class="field"><label>ЯЗЫК</label><select id="language"><option value="ru">Русский</option><option value="en">English</option><option value="de">Deutsch</option><option value="auto">Автоматически</option></select></div><div class="field"><label>АВТОНОМНОСТЬ</label><select id="autonomy"><option value="mixed">Смешанная</option><option value="manual">Только черновики</option><option value="automatic">Автоматическая</option></select></div><label><input id="enabled" type="checkbox" checked> Ассистент активен</label><p><button class="primary" id="save">Сохранить</button></p><div id="saved" class="status"></div></div>
<script>
const tg=window.Telegram?.WebApp;tg?.ready();tg?.expand();const init=tg?.initData||"";let current;
async function api(url,opt={}){const r=await fetch(url,{...opt,headers:{"content-type":"application/json","authorization":"tma "+init}});const d=await r.json();if(!r.ok)throw Error(d.error||"Ошибка");return d}
const $=id=>document.getElementById(id);
function edit(c){current=c;$("home").classList.add("hidden");$("edit").classList.remove("hidden");$("title").textContent=c.title;const p=c.profile||{};for(const k of ["name","persona","topic","goal","personality","style","language","autonomy"])$(k).value=p[k]??({name:"Мой персонаж",topic:"Непринуждённое общение",goal:"Поддерживать естественный и уважительный диалог",personality:"Дружелюбный, тактичный",style:"Кратко и естественно",language:"ru",autonomy:"mixed"}[k]||"");$("enabled").checked=p.enabled!==false}
$("back").onclick=()=>{$("edit").classList.add("hidden");$("home").classList.remove("hidden")};
$("save").onclick=async()=>{const p={};for(const k of ["name","persona","topic","goal","personality","style","language","autonomy"])p[k]=$(k).value;p.enabled=$("enabled").checked;try{await api("/api/chats/"+encodeURIComponent(current.chat_id)+"/profile",{method:"PUT",body:JSON.stringify(p)});$("saved").textContent="Настройки сохранены";current.profile=p}catch(e){$("saved").textContent=e.message}};
async function load(){try{if(!init)throw Error("Открой Mini App из Telegram.");const d=await api("/api/chats");if(!d.chats.length){$("chats").innerHTML='<div class="item">Пока чатов нет. Добавь бота в группу и отправь /bind либо подключи его в Telegram Business. Чаты появятся после первого входящего сообщения.</div>';return}for(const c of d.chats){const b=document.createElement("button");b.className="item";b.textContent=(c.type==="group"?"👥 ":"💬 ")+c.title+" · "+(c.profile?.name||"Настроить");b.onclick=()=>edit(c);$("chats").append(b)}}catch(e){$("status").textContent=e.message}}load();
</script></body></html>`));

app.get("/api/chats", async (request, reply) => {
 let user:any;try{user=await miniAppUser(request)}catch(e:any){return reply.code(401).send({error:e.message})}
 const rows=await sql`
 select x.chat_id::text as chat_id,x.title,x.type,p.name,p.persona,p.topic,p.goal,p.personality,p.style,p.language,p.autonomy,p.enabled
 from (
  select chat_id,coalesce(chat_title,'Telegram Business чат') title,'business'::text type from chat_settings where user_id=${user.id}
  union
  select chat_id,coalesce(chat_title,case when chat_type='private' then 'Личный диалог с TG Assis' else 'Telegram группа' end) title,chat_type::text type from bot_chats where owner_user_id=${user.id} and enabled=true
 ) x left join chat_ai_profiles p on p.user_id=${user.id} and p.chat_id=x.chat_id order by x.title`;
 return {chats:rows.map((r:any)=>({chat_id:r.chat_id,title:r.title,type:r.type,profile:r.name?{name:r.name,persona:r.persona,topic:r.topic,goal:r.goal,personality:r.personality,style:r.style,language:r.language,autonomy:r.autonomy,enabled:r.enabled}:null}))};
});
app.put("/api/chats/:chatId/profile", async (request:any, reply) => {
 let user:any;try{user=await miniAppUser(request)}catch(e:any){return reply.code(401).send({error:e.message})}
 const chatId=String(request.params.chatId);if(!/^-?\d+$/.test(chatId))return reply.code(400).send({error:"Некорректный chat id"});
 const [owned]=await sql`select 1 from chat_settings where user_id=${user.id} and chat_id=${chatId} union all select 1 from bot_chats where owner_user_id=${user.id} and chat_id=${chatId} and enabled=true limit 1`;
 if(!owned)return reply.code(404).send({error:"Чат не найден"});
 const b:any=request.body||{};const val=(v:any,d:string,n=2000)=>String(v??d).trim().slice(0,n);const autonomy=["manual","mixed","automatic"].includes(b.autonomy)?b.autonomy:"mixed";
 await sql`insert into chat_ai_profiles(user_id,chat_id,name,persona,topic,goal,personality,style,language,autonomy,enabled)
 values(${user.id},${chatId},${val(b.name,"Мой персонаж",60)},${val(b.persona,"",3000)},${val(b.topic,"Непринуждённое общение")},${val(b.goal,"Поддерживать естественный диалог")},${val(b.personality,"Дружелюбный")},${val(b.style,"Кратко и естественно",500)},${val(b.language,"ru",20)},${autonomy},${b.enabled!==false})
 on conflict(user_id,chat_id) do update set name=excluded.name,persona=excluded.persona,topic=excluded.topic,goal=excluded.goal,personality=excluded.personality,style=excluded.style,language=excluded.language,autonomy=excluded.autonomy,enabled=excluded.enabled,updated_at=now()`;
 return {ok:true};
});


app.post("/webhook/telegram", async (request, reply) => {
  if (!webhookSecret) return reply.code(503).send({ ok: false, error: "Webhook secret is not configured." });
  const token = request.headers["x-telegram-bot-api-secret-token"];
  if (token !== webhookSecret) return reply.code(401).send({ ok: false });
  const update = request.body as Update;
  try {
    if (update.business_connection) await handleBusinessConnection(update.business_connection);
    if (update.business_message) await handleBusinessMessage(update.business_message);
    if (update.edited_business_message) {
      // Edited messages are stored as context updates; do not auto-reply to edits.
      const m = update.edited_business_message;
      if (m.business_connection_id && m.text) {
        const [connection] = await sql`select user_id from business_connections where id = ${m.business_connection_id}`;
        if (connection) {
          await sql`
            insert into messages (user_id, business_connection_id, chat_id, telegram_message_id, direction, body)
            values (${connection.user_id}, ${m.business_connection_id}, ${m.chat.id}, ${m.message_id}, 'incoming', ${m.text})
          `;
        }
      }
    }
    if (update.message) {
      await handleOwnerCommand(update.message);
      await handleRegularMessage(update.message);
    }
    return reply.send({ ok: true });
  } catch (error) {
    request.log.error(error);
    // Return 200 to prevent Telegram from retrying a failed AI generation indefinitely.
    return reply.send({ ok: false, error: "update_processing_failed" });
  }
});

// Neon Functions invoke a Web-standard fetch handler. Fastify's inject adapter
// keeps the existing routes, hooks and JSON handling without opening a TCP listener.
const fastifyReady = app.ready();
export default {
  async fetch(request: Request): Promise<Response> {
    await fastifyReady;
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const payload = method === "GET" || method === "HEAD" ? undefined : await request.text();
    const result = await app.inject({
      method: method as any,
      url: url.pathname + url.search,
      headers: {
        ...Object.fromEntries(request.headers.entries()),
        host: url.host,
        "x-forwarded-host": url.host,
        "x-forwarded-proto": url.protocol.replace(":", "")
      },
      payload
    });
    const headers = new Headers();
    for (const [key, value] of Object.entries(result.headers)) {
      if (["connection", "keep-alive", "transfer-encoding", "upgrade", "trailer", "content-length"].includes(key.toLowerCase())) continue;
      if (Array.isArray(value)) value.forEach(item => headers.append(key, String(item)));
      else if (value !== undefined) headers.set(key, String(value));
    }
    return new Response(result.body || null, { status: result.statusCode, headers });
  }
};
