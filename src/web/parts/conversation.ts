/* The conversation: the running dialog, its history on disk, conversations
   parked while their job runs, and the effects a dialog step asks for. */
import { storedConfigView } from "../../config.ts";
import { conversationFiles, listConversationsIn, newConversationId, saveConversationAt, type StoredConversation } from "../history.ts";
import { STEP_ACCEPTS } from "../help.ts";
import type { FreeAnswer } from "../beyond.ts";
import { keyRequirement, SEARCHERS } from "../../search.ts";
import type { FacetScope } from "../../sources/openalex.ts";
import { contactMailto } from "../../types.ts";
import { type AnswerView, type DialogContext, type DialogEvent, type DialogState, type DownloadOutcome, type Effect, FACET_LIMIT, initialDialog, isAuthorsOnly, authorsOnlyLabel, reduce, type ReportOutcome, type SearchOutcome, stageOfStep, type StartStage } from "../dialog.ts";
import { listLibrary, stageFile } from "../files.ts";
import type { JobInfo } from "../jobs.ts";
import { AUTHOR_MATCH_LIMIT, LOOKUP_TIMEOUT_MS, errorMessage, paperShortLabel, webSessionId, type ServerCore } from "./core.ts";
import type { WorkFoldersPart } from "./workfolders.ts";
import type { JobStartsPart } from "./jobstarts.ts";

/** Display names of the text search sources (the dialog's summary). */
const SOURCE_LABELS: Record<string, string> = { arxiv: "arXiv", crossref: "CrossRef", openalex: "OpenAlex", semanticscholar: "Semantic Scholar" };

/** A conversation left while its job or model call runs is parked: kept
 * in memory (and saved), so the outcome lands in it and is saved; it
 * leaves the park once idle, or when it is opened again. */
interface Parked { dialog: DialogState; chatSession: string; started: string; computed: string | null }

/** The conversation part of one server. Its state: the dialog, its id and times, the parked conversations. */
export function createConversation(core: ServerCore, work: WorkFoldersPart, starts: JobStartsPart) {
	const { connections, cwd, deps, historyRoot, jobOwner, jobs, options, provider, root } = core;
	const { chatDirOf, chatDirs } = work;
	const { codeTopics, facetBlocks, proposeBlocksFor, startChatJob, startReportJob, startSearchJob, startSelectionJob } = starts;

	/* ---------------- the chat dialog ---------------- */

	const dialogContext = (): DialogContext => {
		const status = provider.status();
		const library = listLibrary(root, cwd, deps.matchLibrary(root)).papers.map((paper) => ({ base: paper.base, title: paper.title, year: paper.year, authors: paper.authors }));
		const ids = Object.keys(SEARCHERS);
		return {
			thisYear: new Date().getFullYear(),
			hasModel: provider.hasModel(),
			modelLabel: status.model ? `${status.model} ${status.via}` : null,
			noModelHint: status.kind === "pi" ? "choose one with /model in pi" : "set the generation model in Settings",
			mailtoSet: Boolean(contactMailto()),
			library,
			sources: ids.filter((id) => !keyRequirement(id)).map((id) => SOURCE_LABELS[id] ?? id),
			sourcesSkipped: ids.filter((id) => keyRequirement(id)).map((id) => SOURCE_LABELS[id] ?? id),
			storedTopics: storedConfigView().codeListTopics ?? [],
			...(options.chatReplay ? { chatReplay: true } : {}),
		};
	};

	let dialog: DialogState = initialDialog(dialogContext());
	/** The page reads what the open step accepts from here (one source of
	 * truth: help.ts); on chip-only steps its placeholder invites a question. */
	const dialogView = () => ({ ...dialog, id: currentId, stage: stageOfStep(dialog.step), chatSession: starts.chatSession, accepts: STEP_ACCEPTS[dialog.step] });
	const broadcastDialog = (): void => {
		const view = dialogView();
		for (const connection of connections) connection.send("dialog", view);
	};
	let currentId = newConversationId();
	let dialogStarted = new Date().toISOString();
	/** When the conversation last started a search or a report (its date in the rail). */
	let dialogComputed: string | null = null;
	/** "Search: <request>", "Report: <first question>" or "Chat: <question>";
	 * null while the conversation has none of these. */
	const conversationTitle = (state: DialogState): string | null => {
		const a = state.answers;
		const clip = (text: string) => text.trim().replace(/\s+/g, " ").slice(0, 300);
		if (a.topic?.trim()) return `Search: ${clip(a.topic)}`;
		if (isAuthorsOnly(a)) return `Search: ${clip(authorsOnlyLabel(a.pickedAuthors, a.authorPosition === "first"))}`;
		// A chat on one PDF is named after the paper once it has a question.
		if (a.paperLabel && a.lastQuestion?.trim()) return clip(a.paperLabel);
		// A chat collects its questions too (as seed for a later report):
		// "Report" only once a report was asked for.
		const reported = a.reported || state.trail.includes("reportKind") || state.trail.includes("questions") || state.trail.includes("reporting");
		if (reported && a.questions?.length) return `Report: ${clip(a.questions[0])}`;
		if (reported) return `Report: summaries of ${clip(a.scope === "library" ? "the library" : a.scopeLabel || a.paperLabel || `${a.scope.length} papers`)}`;
		if (a.lastQuestion?.trim()) return `Chat: ${clip(a.lastQuestion)}`;
		if (a.questions?.length) return `Report: ${clip(a.questions[0])}`;
		return null;
	};
	/** Save the current conversation when it has a title. A failed write
	 * (read-only folder, full disk) must not break the chat: it is reported
	 * once per server run as a dialog note instead. */
	let saveFailureReported = false;
	/** A chat on one PDF opened before the library knew the paper (a dropped
	 * or hand-saved PDF is identified while its first question is answered)
	 * is named after it as soon as its metadata is there. */
	const labelOnePaper = (state: DialogState): DialogState => {
		const a = state.answers;
		if (a.paperLabel || a.scopeLabel || state.activeJob || !a.lastQuestion?.trim() || !Array.isArray(a.scope) || a.scope.length !== 1) return state;
		const base = a.scope[0];
		const paper = listLibrary(root, cwd, deps.matchLibrary(root)).papers.find((entry) => entry.base === base);
		const label = paper ? paperShortLabel(paper) : null;
		return label ? { ...state, answers: { ...a, paperLabel: label } } : state;
	};
	const saveEntry = (entry: StoredConversation): void => {
		saveConversationAt(chatDirOf(entry.title, entry.dialog), entry, chatDirs());
	};
	const persistCurrent = (): void => {
		dialog = labelOnePaper(dialog);
		const title = conversationTitle(dialog);
		if (title === null) return;
		try {
			saveEntry({ version: 1, id: currentId, started: dialogStarted, updated: new Date().toISOString(), ...(dialogComputed ? { computed: dialogComputed } : {}), root, chatSession: starts.chatSession, title, dialog });
		} catch (error) {
			if (saveFailureReported) return;
			saveFailureReported = true;
			applyDialog({ kind: "effectFailed", effect: "newChatSession", error: `the conversation could not be saved to ${historyRoot}: ${errorMessage(error)}` });
		}
	};
	/** Every saved conversation plus the current one, newest change first;
	 * `here` = belongs to this data folder, `current` = the live one. */
	const historyView = () => {
		const { conversations, skipped } = listConversationsIn(chatDirs());
		const title = conversationTitle(dialog);
		const live = title !== null && !conversations.some((entry) => entry.id === currentId)
			? [{ id: currentId, title, started: dialogStarted, updated: new Date().toISOString(), ...(dialogComputed ? { computed: dialogComputed } : {}), root, steps: dialog.trail.length }]
			: [];
		// The current conversation's files come from its live state (the
		// saved copy may lag behind by one change).
		const files = (entry: { id: string; run?: string; report?: { name: string; url: string }; paper?: string; ask?: string; asks?: number }) => (entry.id === currentId ? conversationFiles(dialog) : { run: entry.run, report: entry.report, paper: entry.paper, ask: entry.ask, asks: entry.asks });
		// Per search: whether its HTML report and PRISMA diagram exist yet
		// (a click writes a missing one); only for this data folder.
		const written = (run: string | undefined, home: string) => {
			if (!run) return undefined;
			const has = (file: string) => Boolean(stageFile(root, "lit-search", file) || stageFile(home, "lit-search", file));
			return { html: has(`${run}.html`), prisma: has(`${run}.prisma.svg`) };
		};
		return {
			history: [...live, ...conversations].map((entry) => {
				const here = entry.root === root;
				const { run, report, paper, ask, asks } = files(entry);
				return { ...entry, run, report, paper, ask, asks, written: written(run, entry.root), current: entry.id === currentId, here, kind: entry.title.startsWith("Search:") ? "search" : "synthesis", running: entry.id === currentId ? busy(dialog) : Boolean(parked.get(entry.id) && busy((parked.get(entry.id) as Parked).dialog)) };
			}),
			skipped,
			dir: historyRoot,
		};
	};
	const startFresh = (start?: StartStage, scope?: string[], about?: string, label?: string): void => {
		currentId = newConversationId();
		dialogStarted = new Date().toISOString();
		dialogComputed = null;
		applyDialog({ kind: "restart", start, ...(scope && scope.length ? { scope } : {}), ...(about ? { about } : {}), ...(label ? { label } : {}) });
	};
	const parked = new Map<string, Parked>();
	const busy = (state: DialogState): boolean => Boolean(state.activeJob || state.pending);
	const parkCurrent = (): void => {
		persistCurrent();
		if (busy(dialog)) parked.set(currentId, { dialog, chatSession: starts.chatSession, started: dialogStarted, computed: dialogComputed });
	};
	const saveParked = (id: string, entry: Parked): void => {
		const title = conversationTitle(entry.dialog);
		if (title === null) return;
		try {
			saveEntry({ version: 1, id, started: entry.started, updated: new Date().toISOString(), ...(entry.computed ? { computed: entry.computed } : {}), root, chatSession: entry.chatSession, title, dialog: entry.dialog });
		} catch {
			// the open conversation reports save failures; a parked one stays in memory
		}
	};
	/** Stop the job of a conversation that is closed for good (deleted). */
	const stopJobOf = (state: DialogState): void => {
		if (state.activeJob) jobs.cancel(state.activeJob);
	};
	const broadcastHistory = (): void => {
		for (const connection of connections) connection.send("history", {});
	};

	/** Apply an event to the conversation it belongs to: the open one, or a
	 * parked one (reduced, saved, its effects run on its behalf). An event
	 * for a conversation that is neither (deleted meanwhile) is dropped. */
	const applyTo = (owner: string, event: DialogEvent): void => {
		if (owner === currentId) return applyDialog(event);
		const entry = parked.get(owner);
		if (!entry) return;
		const { state: next, effects } = reduce(entry.dialog, event, dialogContext());
		entry.dialog = next;
		saveParked(owner, entry);
		if (!busy(next) && !effects.length) parked.delete(owner);
		broadcastHistory();
		for (const effect of effects) void runEffect(effect, owner);
	};

	/** Apply one event, tell every tab, run the effects it asked for. */
	const applyDialog = (event: DialogEvent): void => {
		const { state: next, effects } = reduce(dialog, event, dialogContext());
		dialog = next;
		// A new chat session is set before the view goes out, so the page
		// sees one session per new conversation (not a second one after it).
		if (effects.some((effect) => effect.kind === "newChatSession")) starts.chatSession = webSessionId();
		const view = dialogView();
		for (const connection of connections) connection.send("dialog", view);
		persistCurrent();
		for (const effect of effects) if (effect.kind !== "newChatSession") void runEffect(effect);
	};

	/** Translate a finished job into the dialog's event. */
	const jobOutcome = (job: JobInfo): DialogEvent => {
		const r = (job.result ?? {}) as Record<string, unknown>;
		switch (job.kind) {
			case "search": return { kind: "job", job, search: r.outcome as SearchOutcome | undefined };
			case "selection": return { kind: "job", job, download: r.summary as DownloadOutcome | undefined };
			case "chat": return { kind: "job", job, answer: r.answer ? { answer: r.answer, hrefs: r.hrefs, pdfUrls: r.pdfUrls } as AnswerView : undefined, ...(r.free ? { free: r.free as FreeAnswer } : {}), ...(typeof r.searched === "number" ? { searched: r.searched } : {}), ...(typeof r.reply === "string" ? { reply: r.reply } : {}) };
			case "report": return { kind: "job", job, report: typeof r.name === "string" ? { name: r.name, htmlUrl: String(r.htmlUrl), grounded: Boolean(r.grounded), units: Number(r.units ?? 0) } as ReportOutcome : undefined };
			default: return { kind: "job", job };
		}
	};

	/** Run an effect for the conversation that asked for it (`owner`); its
	 * events go back to that conversation even after the user switched. */
	const runEffect = async (effect: Effect, owner: string = currentId): Promise<void> => {
		const sessionOf = (): string => (owner === currentId ? starts.chatSession : parked.get(owner)?.chatSession ?? starts.chatSession);
		const markComputed = (): void => {
			const now = new Date().toISOString();
			if (owner === currentId) dialogComputed = now;
			else { const entry = parked.get(owner); if (entry) entry.computed = now; }
		};
		const started = (job: JobInfo): void => {
			jobOwner.set(job.id, owner);
			applyTo(owner, { kind: "jobStarted", job });
			broadcastHistory();
		};
		try {
			switch (effect.kind) {
				case "proposeBlocks": {
					const { variants, note } = await proposeBlocksFor(effect.query, effect.mode, effect.fresh === true);
					applyTo(owner, { kind: "blocks", variants, ...(note ? { error: note } : {}) });
					return;
				}
				// The helper: one short model call over the step's help text; any
				// failure (no answer, timeout) falls back to the fixed help text.
				case "helpAnswer": {
					try {
						const text = await provider.generate({ system: effect.system, user: effect.user, maxTokens: 300, temperature: 0.2, signal: AbortSignal.timeout(30_000) });
						applyTo(owner, { kind: "helpAnswered", text });
					} catch (error) {
						applyTo(owner, { kind: "helpAnswered", text: null, error: errorMessage(error) });
					}
					return;
				}
				case "loadTopics": {
					const { topics, note } = await codeTopics(effect.query);
					applyTo(owner, { kind: "topics", topics: topics.map((row) => ({ topic: row.topic, lists: row.lists })), ...(note ? { error: note } : {}) });
					return;
				}
				case "loadJournals": {
					const scope: FacetScope = { blocks: facetBlocks(effect.query) };
					if (effect.yearFrom !== undefined) scope.yearFrom = effect.yearFrom;
					if (effect.yearTo !== undefined) scope.yearTo = effect.yearTo;
					const page = await deps.journalFacets(effect.query, FACET_LIMIT, scope);
					const scores = await deps.journalScores(page.listed.map((facet) => facet.id));
					applyTo(owner, { kind: "journals", journals: page.listed.map((facet) => ({ id: facet.id, name: facet.name, works: facet.count, score: scores.get(facet.id) ?? null })) });
					return;
				}
				case "loadAuthors": {
					const scope: FacetScope = { blocks: facetBlocks(effect.query) };
					if (effect.yearFrom !== undefined) scope.yearFrom = effect.yearFrom;
					if (effect.yearTo !== undefined) scope.yearTo = effect.yearTo;
					if (effect.sourceIds.length) scope.sourceIds = effect.sourceIds;
					const page = await deps.authorFacets(effect.query, FACET_LIMIT, scope);
					const metrics = await deps.authorMetrics(page.listed.map((facet) => facet.id));
					applyTo(owner, { kind: "authors", authors: page.listed.map((facet) => ({ id: facet.id, name: facet.name, works: facet.count, ...(metrics.get(facet.id) ?? {}) })) });
					return;
				}
				case "lookupAuthor": {
					const matches = (await deps.autocompleteAuthors(effect.prefix, AbortSignal.timeout(LOOKUP_TIMEOUT_MS))).slice(0, AUTHOR_MATCH_LIMIT);
					applyTo(owner, { kind: "authorLookup", matches });
					return;
				}
				case "startSearch":
					markComputed();
					started(startSearchJob(effect.form).job);
					return;
				case "startSelection":
					started(startSelectionJob({ identifiers: effect.identifiers, confirmed: true, mailto: effect.mailto, saveMailto: effect.saveMailto, withoutUnpaywall: effect.withoutUnpaywall, folder: effect.folder }));
					return;
				case "startChat":
					started(startChatJob({ question: effect.question, papers: effect.papers, source: effect.source, session: sessionOf() }));
					return;
				case "startReport":
					markComputed();
					started(startReportJob({
						papers: effect.papers, questions: effect.questions, summary: effect.summary, detailMode: effect.detailMode, includeReview: effect.includeReview,
						language: effect.language === "de" ? "German" : "English", uiLanguage: effect.language, session: sessionOf(),
						scopeLabel: (owner === currentId ? dialog : parked.get(owner)?.dialog)?.answers?.scopeLabel,
					}, effect.answered ?? [], effect.letters ?? {}));
					return;
				case "newChatSession":
					if (owner === currentId) starts.chatSession = webSessionId();
					else { const entry = parked.get(owner); if (entry) entry.chatSession = webSessionId(); }
					return;
				default:
					return;
			}
		} catch (error) {
			applyTo(owner, { kind: "effectFailed", effect: effect.kind, error: errorMessage(error) });
		}
	};

	return {
		applyDialog,
		applyTo,
		broadcastDialog,
		broadcastHistory,
		conversationTitle,
		get currentId() { return currentId; },
		set currentId(value) { currentId = value; },
		get dialog() { return dialog; },
		set dialog(value) { dialog = value; },
		get dialogComputed() { return dialogComputed; },
		set dialogComputed(value) { dialogComputed = value; },
		get dialogStarted() { return dialogStarted; },
		set dialogStarted(value) { dialogStarted = value; },
		dialogView,
		historyView,
		jobOutcome,
		labelOnePaper,
		parkCurrent,
		parked,
		persistCurrent,
		startFresh,
		stopJobOf,
	};
}

export type ConversationPart = ReturnType<typeof createConversation>;
