import { statSync } from "node:fs";
import { join, normalize, resolve, sep } from "node:path";
import { buildSite } from "./build.ts";

const projectRoot = resolve(import.meta.dir, "..");
const distDir = resolve(projectRoot, "dist");
const parsedPort = Number.parseInt(process.env["PORT"] ?? "4321", 10);
const port =
  Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 4321;

function safeStat(filePath: string): ReturnType<typeof statSync> | undefined {
  try {
    return statSync(filePath);
  } catch {
    return undefined;
  }
}

const stats = await buildSite(projectRoot);
console.log(
  `Built ${stats.recipeCount} recipes (${stats.htmlPagesWritten} pages) in ${stats.elapsedMs} ms.`,
);

const server = Bun.serve({
  port,
  fetch(req) {
    const url = new URL(req.url);
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    const safeRel = normalize(decodedPath)
      .replace(/^(\.\.(\/|\\|$))+/, "")
      .replace(/^[/\\]+/, "");
    let candidate = resolve(distDir, safeRel);

    if (candidate !== distDir && !candidate.startsWith(`${distDir}${sep}`)) {
      return new Response("Forbidden", { status: 403 });
    }

    let candidateStat = safeStat(candidate);
    if (candidateStat?.isDirectory() === true) {
      candidate = join(candidate, "index.html");
      candidateStat = safeStat(candidate);
    } else if (candidateStat === undefined) {
      const htmlAlt = `${candidate}.html`;
      const htmlAltStat = safeStat(htmlAlt);
      if (htmlAltStat?.isFile() === true) {
        candidate = htmlAlt;
        candidateStat = htmlAltStat;
      } else {
        const indexAlt = join(candidate, "index.html");
        const indexAltStat = safeStat(indexAlt);
        if (indexAltStat?.isFile() === true) {
          candidate = indexAlt;
          candidateStat = indexAltStat;
        }
      }
    }

    if (candidateStat?.isFile() !== true) {
      const custom404 = join(distDir, "404.html");
      if (safeStat(custom404)?.isFile() === true) {
        return new Response(Bun.file(custom404), {
          status: 404,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      return new Response("Not Found", { status: 404 });
    }

    const headers = new Headers();
    headers.set("X-Content-Type-Options", "nosniff");
    if (candidate.endsWith(".html") || candidate.endsWith("sw.js")) {
      headers.set("Cache-Control", "no-store");
    }

    return new Response(Bun.file(candidate), { headers });
  },
});

console.log(`Preview server listening at http://localhost:${server.port}/`);
