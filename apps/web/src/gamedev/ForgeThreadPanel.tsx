import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { ExternalLinkIcon, MessageSquareIcon, SendIcon } from "lucide-react";
import { useState } from "react";

import { resolveThreadStatusPill } from "../components/Sidebar.logic";
import { m } from "../i18n/messages";
import { newMessageId } from "../lib/utils";
import { useThreadShellsForProjectRefs } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatRelativeTimeLabel } from "../timestampFormat";

const THREAD_LIMIT = 8;

export function ForgeThreadPanel(props: {
  readonly project: EnvironmentProject | null;
  readonly selectedThreadId: string | null;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly brief: string | null;
}) {
  const projectRefs = props.project
    ? [scopeProjectRef(props.project.environmentId, props.project.id)]
    : [];
  const threads = useThreadShellsForProjectRefs(projectRefs)
    .filter((thread) => thread.archivedAt === null)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, THREAD_LIMIT);
  const selected = threads.find((thread) => thread.id === props.selectedThreadId) ?? null;

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const handleIterate = async () => {
    const text = draft.trim();
    if (!selected || text.length === 0 || sending) return;
    setSending(true);
    setNotice(null);
    const result = await startThreadTurn({
      environmentId: selected.environmentId,
      input: {
        threadId: selected.id,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: selected.runtimeMode,
        interactionMode: selected.interactionMode,
        dispatchMode: "auto",
        createdAt: new Date().toISOString(),
      },
    });
    setSending(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setNotice({ tone: "error", text: thrownErrorMessage(error, m) ?? "Could not send." });
      return;
    }
    setDraft("");
    setNotice({ tone: "ok", text: `Sent to ${selected.title}` });
  };

  return (
    <section className="flex min-h-[320px] flex-col rounded-lg border border-slate-800 bg-[#111622] p-3 xl:col-span-12">
      <div className="mb-2 flex items-center justify-between border-b border-slate-800/80 pb-2">
        <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
          5 · Threads & Iterate
        </h2>
        <span className="font-mono text-3xs text-slate-400">
          {props.project ? props.project.title : "No project"}
        </span>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="min-h-0 space-y-1.5 overflow-y-auto pr-1">
          {threads.length === 0 ? (
            <p className="font-mono text-2xs text-slate-500">No threads in this project yet.</p>
          ) : (
            threads.map((thread) => (
              <ForgeThreadRow
                key={thread.id}
                thread={thread}
                selected={thread.id === selected?.id}
                onSelect={() => props.onSelectThread(thread)}
              />
            ))
          )}
        </div>

        <div className="flex min-h-0 flex-col gap-2">
          <div className="flex items-center justify-between gap-2 font-mono text-3xs text-slate-400">
            <span className="truncate">
              {selected ? `→ ${selected.title}` : "Select a thread to iterate"}
            </span>
            <button
              type="button"
              disabled={!props.brief}
              onClick={() => props.brief && setDraft(props.brief)}
              className="shrink-0 rounded border border-slate-700 px-1.5 py-0.5 text-slate-300 hover:border-amber-500/60 disabled:opacity-40"
            >
              Use iteration brief
            </button>
          </div>
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void handleIterate();
              }
            }}
            placeholder="Tell the selected thread what to fix next…"
            className="min-h-28 flex-1 resize-none rounded border border-slate-700 bg-slate-950 px-2.5 py-2 font-mono text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2">
            <span
              className={
                notice?.tone === "error"
                  ? "truncate font-mono text-3xs text-rose-300"
                  : "truncate font-mono text-3xs text-emerald-300"
              }
            >
              {notice?.text ?? ""}
            </span>
            <button
              type="button"
              disabled={!selected || draft.trim().length === 0 || sending}
              onClick={() => void handleIterate()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded border border-amber-500/50 bg-amber-500/15 px-3 py-1 font-mono text-xs text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
            >
              <SendIcon className="size-3" />
              {sending ? "Sending…" : "Iterate"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function ForgeThreadRow(props: {
  readonly thread: EnvironmentThreadShell;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const messages = useMessages();
  const { thread } = props;
  const status = resolveThreadStatusPill({ thread });
  const model = thread.modelSelection?.model ?? null;

  return (
    <div
      className={
        props.selected
          ? "flex items-start gap-2 rounded border border-amber-500/60 bg-amber-500/10 px-2.5 py-1.5"
          : "flex items-start gap-2 rounded border border-slate-800/70 bg-slate-950/40 px-2.5 py-1.5 hover:border-slate-700"
      }
    >
      <button type="button" onClick={props.onSelect} className="min-w-0 flex-1 text-left">
        <div className="flex items-center gap-1.5">
          <MessageSquareIcon className="size-3 shrink-0 text-slate-500" />
          <span className="truncate text-xs text-slate-100">{thread.title}</span>
        </div>
        <div className="mt-0.5 flex items-center gap-2 font-mono text-3xs text-slate-400">
          {status ? (
            <span className={`inline-flex items-center gap-1 ${status.colorClass}`}>
              <span className={`size-1.5 rounded-full ${status.dotClass}`} />
              {messages(status.label)}
            </span>
          ) : null}
          {model ? <span className="truncate">{model}</span> : null}
          {thread.branch ? <span className="truncate">{thread.branch}</span> : null}
          <span className="ml-auto shrink-0">{formatRelativeTimeLabel(thread.updatedAt)}</span>
        </div>
      </button>
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id))}
        aria-label="Open thread"
        className="mt-0.5 shrink-0 text-slate-500 hover:text-amber-300"
      >
        <ExternalLinkIcon className="size-3" />
      </Link>
    </div>
  );
}
