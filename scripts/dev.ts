import { existsSync, statSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import { buildSite } from "./build.ts";

const projectRoot = resolve(import.meta.dir, "..");
const distDir = join(projectRoot, "dist");
const port = Number.parseInt(process.env["PORT"] ?? "4321", 10);

const stats = await buildSite(projectRoot);
console.log(
  `Built ${stats.recipeCount} recipes (${stats.htmlPagesWritten} pages) in ${stats.elapsedMs} ms.`,
);

const server = Bun.serve({
  port,
  fetch(req) {
    const url = new URL(req.url);
    const decodedPath = decodeURIComponent(url.pathname);
    const safeRel = normalize(decodedPath).replace(/^(\.\.(\/|\\|$))+/, "");
    let candidate = join(distDir, safeRel);

    if (!candidate.startsWith(distDir)) {
      return new Response("Forbidden", { status: 403 });
    }

    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      candidate = join(candidate, "index.html");
    } else if (!existsSync(candidate) && existsSync(`${candidate}.html`)) {
      candidate = `${candidate}.html`;
    } else if (!existsSync(candidate) && existsSync(join(candidate, "index.html"))) {
      candidate = join(candidate, "index.html");
    }

    if (!existsSync(candidate) || statSync(candidate).isDirectory()) {
      const custom404 = join(distDir, "404.html");
      if (existsSync(custom404)) {
        return new Response(Bun.file(custom404), {
          status: 404,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }

    return new Response(Bun.file(candidate));
  },
});

console.log(`Preview server listening at http://localhost:${server.port}/`);
