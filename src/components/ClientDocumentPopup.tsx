import { useEffect, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { format, parseISO } from "date-fns";
import { Bell, ChevronRight } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { type Task, useTasks } from "@/hooks/use-data";
import { isPendingRequest } from "@/lib/portal-document-requests";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

function noticeKey(task: Task) {
  return `${task.id}:${task.client_document_requested_at ?? task.created_at}`;
}

export function ClientDocumentPopup() {
  const { user, clientId } = useAuth();
  const navigate = useNavigate();
  const viewingRequest = useRouterState({
    select: (s) =>
      s.location.pathname === "/portal/entregas" &&
      new URLSearchParams(s.location.searchStr).get("request"),
  });
  // Also pick up pending requests that predate the bell, or a login linked later.
  const { data: tasks = [], isFetchedAfterMount, isError } = useTasks(60_000);
  const storageKey = `portal-requests-seen:${user?.id}`;
  const [seen, setSeen] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(storageKey) ?? "[]"));
    } catch {
      return new Set();
    }
  });
  const pending = tasks.filter(
    (task) => !task.is_demo && isPendingRequest(task, clientId) && !seen.has(noticeKey(task)),
  );
  const viewed = pending.find((task) => task.id === viewingRequest);
  const viewedKey = viewed && noticeKey(viewed);
  // Opening from the bell counts as viewing this request, too.
  useEffect(() => {
    if (viewedKey) setSeen((current) => new Set([...current, viewedKey]));
  }, [viewedKey]);
  useEffect(() => {
    if (!seen.size) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify([...seen].slice(-500)));
    } catch {
      /* Session only */
    }
  }, [storageKey, seen]);
  if (!user || !isFetchedAfterMount || isError || !pending.length || viewingRequest) return null;

  function dismiss() {
    setSeen(new Set([...seen, ...pending.map(noticeKey)]));
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-xl">
        <DialogHeader className="text-left">
          <DialogTitle className="flex items-center gap-2 pr-5">
            <Bell className="h-5 w-5 shrink-0 text-primary" />
            {pending.length === 1
              ? "Documento solicitado"
              : `${pending.length} solicitações de documentos`}
          </DialogTitle>
          <DialogDescription>
            A equipe Jacoby aguarda seu envio. Abra a solicitação para anexar os documentos.
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-2">
          {pending.map((task) => (
            <button
              type="button"
              key={task.id}
              className="flex w-full items-center gap-3 rounded-lg border bg-primary/5 p-3 text-left text-sm hover:bg-primary/10"
              onClick={() => {
                dismiss();
                void navigate({ to: "/portal/entregas", search: { request: task.id } });
              }}
            >
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="block font-medium">{task.title}</span>
                {task.due_date && (
                  <span className="text-xs text-muted-foreground">
                    Prazo: {format(parseISO(task.due_date), "dd/MM/yyyy")}
                  </span>
                )}
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-primary" />
            </button>
          ))}
        </div>
        <Button variant="outline" onClick={dismiss}>
          Ver depois
        </Button>
      </DialogContent>
    </Dialog>
  );
}
