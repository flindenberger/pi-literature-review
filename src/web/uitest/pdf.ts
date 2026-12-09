/**
 * A small text PDF built by code, for the browser tests: one page per
 * entry, one line of Helvetica text per string. No file from outside, so
 * the tests need neither a download nor a licence note.
 */

const escapeText = (text: string): string => text.replace(/[\\()]/g, (char) => `\\${char}`);

/** The PDF's bytes. `pages[n]` holds the lines of page n + 1. */
export function textPdf(pages: string[][]): Buffer {
	const objects: string[] = [];
	const add = (body: string): number => objects.push(body);
	const catalog = add("");
	const tree = add("");
	const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
	const kids: number[] = [];
	for (const lines of pages) {
		const text = lines.map((line, index) => `${index === 0 ? "72 760 Td" : "0 -16 Td"} (${escapeText(line)}) Tj`).join("\n");
		const stream = `BT\n/F1 11 Tf\n${text}\nET`;
		const content = add(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
		kids.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`));
	}
	objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
	objects[tree - 1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((kid) => `${kid} 0 R`).join(" ")}] >>`;

	let out = "%PDF-1.4\n";
	const offsets: number[] = [];
	objects.forEach((body, index) => {
		offsets.push(Buffer.byteLength(out, "latin1"));
		out += `${index + 1} 0 obj\n${body}\nendobj\n`;
	});
	const xref = Buffer.byteLength(out, "latin1");
	out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
	out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, "latin1");
}
