/**
 * The web interface server: a small node:http server on 127.0.0.1 that
 * serves the single-page interface, runs the three stages through the
 * SAME engines the terminal commands use (search, selection, synthesis),
 * streams progress over SSE and hands out the reports from the output
 * folders. No framework, no new dependency.
 *
 * Protection: the server binds to the loopback address only; every
 * request needs the random token -- as the first visit's ?token= query
 * (answered with an HttpOnly, SameSite=Strict cookie and a redirect) or
 * as a bearer header; the Host header must name the loopback address
 * (DNS rebinding); API answers carry Cache-Control: no-store. Several
 * jobs run side by side, each with its own abort switch (jobs.ts); every
 * job the dialog starts belongs to its conversation, and a conversation
 * left while busy is parked until its outcome has arrived.
 *
 * The one inviolable rule holds here as everywhere: the server passes
 * citation data from the engines through unchanged and never rewrites it.
 * Every engine call is injectable (deps) so the routes test offline.
 *
 * This file holds the start, the protection, the error answers and the
 * hand-over of each request. What keeps state lives in parts/ (one
 * factory per part, made in a fixed order below); the API routes live
 * in routes/ as tables "METHOD /api/path" -> answer.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { listLibrary } from "./files.ts";
import { migrateStore } from "../migrate.ts";
import { HttpError, createCore, errorMessage, hostAllowed, json, type RouteCall, type Routes, type WebServer, type WebServerOptions } from "./parts/core.ts";
import { createLibrary } from "./parts/library.ts";
import { createWorkFolders } from "./parts/workfolders.ts";
import { createJobStarts } from "./parts/jobstarts.ts";
import { createConversation } from "./parts/conversation.ts";
import { createStatus } from "./parts/status.ts";
import { createNotebooks } from "./parts/notebooks.ts";
import { libraryRoutes } from "./routes/library.ts";
import { dialogRoutes } from "./routes/dialog.ts";
import { chatRoutes } from "./routes/chat.ts";
import { notesRoutes } from "./routes/notes.ts";
import { notebookRoutes } from "./routes/notebook.ts";
import { collectionRoutes } from "./routes/collections.ts";
import { searchRoutes } from "./routes/search.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { fileRoutes } from "./routes/files.ts";
export { DEFAULT_WEB_PORT, countPdfs, hostAllowed, paperLabel, paperShortLabel, realWebDeps, samePdf, uploadName, webSessionId } from "./parts/core.ts";
export type { WebDeps, WebServer, WebServerOptions } from "./parts/core.ts";

const COOKIE = "plr_token";

/** Shown to a browser that opens the interface without its access key. */
const KEY_NEEDED_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>pi-literature-review</title>
<style>
body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color: #1c1c1c; background: #fdfdfc; line-height: 1.5; }
main { max-width: 34rem; margin: 12vh auto; padding: 0 1.5rem; }
h1 { font-size: 1.3rem; margin: 0 0 0.8rem; }
p { margin: 0.6rem 0; }
code { font-family: "DejaVu Sans Mono", Consolas, monospace; font-size: 0.88em; background: #f1f1ec; padding: 0.05em 0.3em; border-radius: 3px; }
ul { padding-left: 1.2rem; }
li { margin: 0.35rem 0; }
</style></head>
<body><main>
<h1>This page needs its full address</h1>
<p>The literature-review interface only opens through the address that carries its access key (<code>...?token=...</code>), so other websites and programs on this computer cannot use it. This browser does not have the key yet.</p>
<ul>
<li><b>In Pi:</b> type <code>/pi-literature-review</code> again. It opens your default browser and prints the full address.</li>
<li><b>Without Pi:</b> the terminal running <code>npx pi-literature-review web</code> shows the full address.</li>
</ul>
<p>To use another browser, copy that full address, including <code>?token=...</code>, into it. After a restart of Pi or the server the address changes.</p>
</main></body></html>
`;

function cookieValue(req: IncomingMessage, name: string): string | null {
	const header = req.headers.cookie;
	if (!header) return null;
	for (const part of header.split(";")) {
		const [key, ...rest] = part.trim().split("=");
		if (key === name) return decodeURIComponent(rest.join("="));
	}
	return null;
}

export async function startWebServer(options: WebServerOptions): Promise<WebServer> {
	const core = createCore(options);
	const lib = createLibrary(core);
	const work = createWorkFolders(core, lib);
	const starts = createJobStarts(core, lib, work);
	const talk = createConversation(core, work, starts);
	const status = createStatus(core, lib, starts);
	const notebooks = createNotebooks(core, lib, work);
	const libraryApi = libraryRoutes(core, lib, work);
	const dialogApi = dialogRoutes(core, work, starts, talk, status);
	const chatApi = chatRoutes(core, lib, work, starts);
	const notesApi = notesRoutes(core, lib, work);
	const notebookApi = notebookRoutes(core, work, status, notebooks);
	const collectionApi = collectionRoutes(core, lib, work, talk, notebooks);
	const searchApi = searchRoutes(core, work, starts, talk);
	const settingsApi = settingsRoutes(core, lib, work, status);
	const filesApi = fileRoutes(core, work);
	const { basePath, connections, cwd, deps, jobOwner, jobs, marimo, root, token } = core;
	const { indexer, kickIndex } = lib;
	const { rehomeChatsAndReports } = work;
	const { applyTo, broadcastHistory, jobOutcome } = talk;
	const routes: Routes = { ...libraryApi.routes, ...dialogApi.routes, ...chatApi.routes, ...notesApi.routes, ...notebookApi.routes, ...collectionApi.routes, ...searchApi.routes, ...settingsApi.routes, ...filesApi.routes };

	let server: Server;
	jobs.subscribe((event) => {
		for (const connection of connections) connection.send(event.type, event);
		if (event.type === "job" && event.job.state !== "running") {
			const owner = jobOwner.get(event.job.id);
			jobOwner.delete(event.job.id);
			if (owner !== undefined) applyTo(owner, jobOutcome(event.job));
			broadcastHistory();
			// New PDFs from a download: index them in the background.
			if (event.job.kind === "selection" && event.job.state === "done") kickIndex();
		}
	});

	/* ---------------- routes ---------------- */

	const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		const url = new URL(req.url ?? "/", `http://127.0.0.1:${core.port}`);
		const path = basePath && url.pathname.startsWith(`${basePath}/`) ? url.pathname.slice(basePath.length) : url.pathname;
		const method = req.method ?? "GET";

		if (!hostAllowed(req.headers.host, core.port)) throw new HttpError(403, "unexpected Host header");
		// The notebook relay: marimo's chat reaches the model here, with the
		// per-process key in the path (marimo has no cookie of ours).
		if (path.startsWith("/nb-llm/")) return notebookApi.relay({ req, res, url, path, method, route: "" });

		// Token: first visit with ?token= sets the cookie and redirects to
		// the clean address; afterwards the cookie (or a bearer header) counts.
		const queryToken = url.searchParams.get("token");
		if (queryToken !== null) {
			if (queryToken !== token) throw new HttpError(401, "invalid token");
			res.writeHead(302, {
				"set-cookie": `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`,
				location: path === "/" ? "/" : path,
				"cache-control": "no-store",
			});
			res.end();
			return;
		}
		const bearer = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
		if (cookieValue(req, COOKIE) !== token && bearer !== token) {
			// A page opened in a browser without the key (e.g. the short
			// address copied into a second browser) gets a page that says
			// what to do; API calls keep the JSON error.
			if (method === "GET" && /text\/html/.test(req.headers.accept ?? "")) {
				res.writeHead(401, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
				res.end(KEY_NEEDED_PAGE);
				return;
			}
			throw new HttpError(401, "not authorized -- open the address printed in pi (it carries the token)");
		}

		const call: RouteCall = { req, res, url, path, method, route: `${method} ${path}` };
		if (!path.startsWith("/api/")) return filesApi.serve(call);
		const route = call.route;
		if (method === "POST" && /^\/api\/jobs\/[^/]+\/cancel$/.test(path)) {
			const id = decodeURIComponent(path.split("/")[3]);
			return json(res, 200, { cancelled: jobs.cancel(id) });
		}
		if (route === "POST /api/stop") {
			json(res, 200, { stopping: true });
			setTimeout(() => {
				void close().then(() => options.onStop?.());
			}, 50);
			return;
		}
		const found = routes[route];
		if (!found) throw new HttpError(404, `no route ${route}`);
		await found(call);
	};

	server = createServer((req, res) => {
		handle(req, res).catch((error: unknown) => {
			if (res.headersSent) {
				res.end();
				return;
			}
			const status = error instanceof HttpError ? error.status : 500;
			json(res, status, { error: errorMessage(error) });
		});
	});
	server.keepAliveTimeout = 5_000;

	const listen = (wanted: number) => new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(wanted, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
	// Notes, notebooks and collections of the layout before papers/ move
	// to their new folders before the first request (migrate.ts; copies,
	// nothing is deleted, system/migration.log says what went where).
	if (!options.demo) {
		try {
			migrateStore(root, listLibrary(root, cwd, deps.matchLibrary(root)).papers.map((paper) => ({
				base: paper.base,
				doi: paper.doi || (paper.arxiv_id ? `10.48550/arxiv.${paper.arxiv_id}` : ""),
				title: paper.title ?? "",
				authors: paper.authors ?? [],
				year: paper.year ?? null,
				file: paper.file,
			})));
		} catch { /* the old folders stay as they are; the next start tries again */ }
		try {
			rehomeChatsAndReports();
		} catch { /* they stay where they are and are still found there */ }
	}
	if (options.port === undefined && options.preferPort) {
		await listen(options.preferPort).catch(() => listen(0));
	} else {
		await listen(options.port ?? 0);
	}
	core.port = (server.address() as AddressInfo).port;
	// The first background pass a moment after the start (the page loads first).
	if (options.backgroundIndex) setTimeout(kickIndex, 3_000).unref();

	let closed: Promise<void> | null = null;
	const close = (): Promise<void> => {
		if (closed) return closed;
		closed = new Promise<void>((resolve) => {
			indexer.stop();
			marimo.stopAll();
			jobs.cancel();
			for (const connection of connections) connection.close();
			connections.clear();
			server.close(() => resolve());
			server.closeAllConnections();
		});
		return closed;
	};

	return {
		url: `http://127.0.0.1:${core.port}/?token=${token}`,
		port: core.port,
		token,
		root,
		close,
	};
}
