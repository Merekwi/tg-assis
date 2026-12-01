import "dotenv/config";
import Fastify from "fastify";
import postgres from "postgres";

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

const required = ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "OPENROUTER_API_KEY", "DATABASE_URL"] as const;
for (const key of required) if (!process.env[key]) throw new Error(`Missing environment variable: ${key}`);

const botToken = process.env.TELEGRAM_BOT_TOKEN!;
const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET!;
const openRouterKey = process.env.OPENROUTER_API_KEY!;
const model = process.env.OPENROUTER_MODEL || "openai/gpt-4o-mini";
const sql = postgres(process.env.DATABASE_URL!, { max: 10, idle_timeout: 20, connect_timeout: 10 });
const app = Fastify({ logger: true, bodyLimit: 1024 * 1024 });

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
        `Язык: ${profile.language}. Тема: ${profile.topic}. Цель: ${profile.goal}.`,
        `Характер: ${profile.personality}. Стиль: ${profile.style}.`,
        memory?.summary ? `Память о собеседнике (проверяй её по истории, не считай безусловной истиной): ${memory.summary}` : ""
      ].filter(Boolean).join("\n")
    },
    ...history.reverse().map((m: any) => ({
      role: m.direction === "incoming" ? "user" : "assistant",
      content: m.body
    })),
    { role: "user", content: incoming }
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
    insert into chat_settings (user_id, business_connection_id, chat_id)
    values (${connection.user_id}, ${connectionId}, ${message.chat.id})
    on conflict (business_connection_id, chat_id) do update set last_message_at = now()
    returning *
  `;
  if (!chat?.enabled) return;

  await sql`
    insert into messages (user_id, business_connection_id, chat_id, telegram_message_id, direction, body)
    values (${connection.user_id}, ${connectionId}, ${message.chat.id}, ${message.message_id}, 'incoming', ${incoming})
  `;

  const profile = await getProfile(connection.user_id);
  if (!profile.enabled) return;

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
  const profile = await getProfile(owner.id);
  if (!profile.enabled) return;

  await sql`
    insert into messages (user_id, chat_id, telegram_message_id, direction, body)
    values (${owner.id}, ${destinationChatId}, ${message.message_id}, 'incoming', ${incoming})
  `;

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
      insert into bot_chats (owner_user_id, chat_id, chat_title, enabled)
      values (${owner.id}, ${message.chat.id}, ${message.chat.title ?? null}, true)
      on conflict (chat_id) do update set
        owner_user_id = excluded.owner_user_id,
        chat_title = excluded.chat_title,
        enabled = true,
        updated_at = now()
    `;
    await telegram("sendMessage", { chat_id: message.chat.id, text: "Эта группа подключена к вашему AI-ассистенту. Он будет отвечать на новые текстовые сообщения." });
    return;
  }
  if (text === "/start" || text === "/help") {
    const user = await ensureUser(fromId);
    await notifyOwner(fromId,
      "TG Assis готов к настройке.\n\nНапишите сообщение, чтобы поговорить со своим AI-ассистентом.\nДобавьте бота в группу и отправьте /bind, чтобы подключить её.\n/status — состояние\n/pause — выключить ассистента\n/resume — включить ассистента.");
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

app.get("/health", async () => ({ ok: true, service: "tg-assis" }));

app.post("/webhook/telegram", async (request, reply) => {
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

const port = Number(process.env.PORT || 3000);
await app.listen({ port, host: "0.0.0.0" });
