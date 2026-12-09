/* Everything that is not an API route: the page's own files, reports,
   PDFs, note images. */
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChatReport, SynthReport } from "../../synthesis.ts";
import { NETWORK_PAGE_NAME, renderNetworkHtml } from "../../network.ts";
import { renderPaperChatReportHtml, renderSynthReportHtml } from "../../render.ts";
import { NOTE_IMAGE_DIR, noteImagePath } from "../../notes.ts";
import { FILE_TYPES, reportFile, pdfFile, safeName, stageFile, stageOf } from "../files.ts";
import { HttpError, PDF_ROUTE, type RouteCall, type Routes, type ServerCore } from "../parts/core.ts";
import type { WorkFoldersPart } from "../parts/workfolders.ts";

/** pdf.js as unpdf bundles it (display layer included), for the viewer page. */
const PDFJS_BUILD = fileURLToPath(import.meta.resolve("unpdf/pdfjs"));
/** Hides the terminal hand-off (tick column, copy steps) in search reports
 * opened in the browser; the file on disk keeps it for the terminal. */
const BROWSER_REPORT_STYLE = `<style>.selectsteps, td.pickcell > *, th[title^="Select rows"] > * { display: none !important; }
table col:first-child { width: 0 !important; }
td.pickcell, th[title^="Select rows"] { padding: 0 !important; border-left: 0 !important; border-right: 0 !important; }</style>`;
const STATIC_DIR = fileURLToPath(new URL("../static/", import.meta.url));

/** The file routes of one server. */
export function fileRoutes(core: ServerCore, work: WorkFoldersPart) {
	const { cwd, root, viewerPdfHref } = core;
	const { dataRoots } = work;

	/** The synthesis page re-rendered from its JSON sidecar with /pdf/
	 * links (null when the sidecar is neither report kind). */
	const renderSynthesisPage = (sidecar: string): string | null => {
		let payload: Record<string, any>;
		try {
			payload = JSON.parse(readFileSync(sidecar, "utf8"));
		} catch {
			return null;
		}
		try {
			if (Array.isArray(payload?.units) && Array.isArray(payload?.papers)) {
				return renderSynthReportHtml(payload as SynthReport, { pdfHref: viewerPdfHref });
			}
			if (Array.isArray(payload?.rounds) && payload?.paper?.pdf_path) {
				return renderPaperChatReportHtml(payload as ChatReport, { pdfHref: viewerPdfHref });
			}
		} catch {
			return null;
		}
		return null;
	};

	const serveStatic = (res: ServerResponse, name: string, dir = STATIC_DIR): void => {
		const safe = safeName(name);
		if (!safe) throw new HttpError(404, "not found");
		serveFile(res, join(dir, safe));
	};

	const serveFile = (res: ServerResponse, file: string): void => {
		let size: number;
		try {
			size = statSync(file).size;
		} catch {
			throw new HttpError(404, "not found");
		}
		const extension = file.toLowerCase().split(".").pop() ?? "";
		res.writeHead(200, {
			"content-type": FILE_TYPES[extension] ?? "application/octet-stream",
			"content-length": size,
			"cache-control": "no-store",
		});
		createReadStream(file).pipe(res);
	};
	/** Everything that is not an API route: the page's own files, reports, PDFs and note images. */
	const serve = async ({ res, path, method }: RouteCall): Promise<void> => {
		// Interface files.
		if (method === "GET" && (path === "/" || path === "/index.html")) return serveStatic(res, "index.html");
		// The PDF viewer's pdf.js: the build the package already ships (unpdf).
		if (method === "GET" && path === "/static/pdfjs.mjs") return serveFile(res, PDFJS_BUILD);
		if (method === "GET" && path.startsWith("/static/pdfjs/")) return serveStatic(res, path.slice("/static/pdfjs/".length), join(STATIC_DIR, "pdfjs"));
		// The page's own modules (static/app/) import each other by file name.
		if (method === "GET" && path.startsWith("/static/app/")) return serveStatic(res, path.slice("/static/app/".length), join(STATIC_DIR, "app"));
		if (method === "GET" && path.startsWith("/static/")) return serveStatic(res, path.slice("/static/".length));

		// Output files: reports and sidecars from the three stage folders;
		// synthesis pages re-rendered with server PDF links when the JSON
		// sidecar is there (the file on disk keeps its file:// links).
		if (method === "GET" && path.startsWith("/files/")) {
			const [stageName, ...rest] = path.slice("/files/".length).split("/");
			const stage = stageOf(stageName);
			const name = rest.length === 1 ? decodeURIComponent(rest[0]) : "";
			// The citation graph is one static page: served from this
			// version's code, so an older copy on disk never shows.
			if (stage === "lit-search" && name === NETWORK_PAGE_NAME) {
				res.writeHead(200, { "content-type": FILE_TYPES.html, "cache-control": "no-store" });
				res.end(renderNetworkHtml());
				return;
			}
			const home = stage && name ? dataRoots().find((dir) => stageFile(dir, stage, name)) : undefined;
			// A paper report lies in the reports/ part of its papers' folder.
			const file = stage && home ? stageFile(home, stage, name) : stage === "lit-synthesis" && name ? reportFile(root, name) : null;
			if (!file || !stage) throw new HttpError(404, "no such file");
			if (stage === "lit-synthesis" && name.toLowerCase().endsWith(".html")) {
				const beside = file.replace(/\.html?$/i, ".json");
				const sidecar = existsSync(beside) ? beside : null;
				const rendered = sidecar ? renderSynthesisPage(sidecar) : null;
				if (rendered !== null) {
					res.writeHead(200, { "content-type": FILE_TYPES.html, "cache-control": "no-store" });
					res.end(rendered);
					return;
				}
			}
			// A search report in the browser: the tick column and the
			// "copy into the Pi chat" steps belong to the terminal flow (the
			// browser downloads from its result list), so they are hidden.
			if (stage === "lit-search" && /\.html?$/i.test(name)) {
				const html = readFileSync(file, "utf8").replace("</head>", `${BROWSER_REPORT_STYLE}</head>`);
				res.writeHead(200, { "content-type": FILE_TYPES.html, "cache-control": "no-store" });
				res.end(html);
				return;
			}
			return serveFile(res, file);
		}
		if (method === "GET" && path.startsWith(`${PDF_ROUTE}/`)) {
			const name = decodeURIComponent(path.slice(PDF_ROUTE.length + 1));
			const file = pdfFile(root, cwd, name);
			if (!file) throw new HttpError(404, "no such PDF in the library");
			return serveFile(res, file);
		}

		// Images of the paper notes: /notes/<folder>/img/<file>.
		if (method === "GET" && path.startsWith("/notes/")) {
			const parts = path.slice("/notes/".length).split("/").map((part) => decodeURIComponent(part));
			const file = parts.length === 3 && parts[1] === NOTE_IMAGE_DIR ? noteImagePath(root, parts[0], parts[2]) : null;
			if (!file) throw new HttpError(404, "no such note image");
			return serveFile(res, file);
		}
		throw new HttpError(404, "not found");
	};

	const routes: Routes = {
	};
	return { routes, serve };
}
