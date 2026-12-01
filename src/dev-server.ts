import "dotenv/config";
import Fastify from "fastify";
import handler from "./index.js";

const server = Fastify({ logger: true, bodyLimit: 1024 * 1024 });

server.all("/*", async (request, reply) => {
  const host = String(request.headers.host || "localhost");
  const url = new URL(request.url, "http://" + host);
  const headers = new Headers();

  for (const [key, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) value.forEach(item => headers.append(key, item));
    else headers.set(key, String(value));
  }

  const method = request.method.toUpperCase();
  let body: string | undefined;
  if (method !== "GET" && method !== "HEAD") {
    if (typeof request.body === "string") body = request.body;
    else if (Buffer.isBuffer(request.body)) body = request.body.toString("utf8");
    else if (request.body !== undefined) body = JSON.stringify(request.body);
  }

  const webRequest = new Request(url, { method, headers, body });
  const response = await handler.fetch(webRequest);

  reply.code(response.status);
  response.headers.forEach((value, key) => reply.header(key, value));
  return reply.send(Buffer.from(await response.arrayBuffer()));
});

const port = Number(process.env.PORT || 3000);
await server.listen({ port, host: "0.0.0.0" });
