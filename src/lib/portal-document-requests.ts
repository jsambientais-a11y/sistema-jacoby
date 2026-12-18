import DOMPurify from "dompurify";
import type { Task } from "@/hooks/use-data";

// Only the signed-in portal renders task content. Handle old, escaped editor markup too.
function editorContent(value: string) {
  if (!/<[a-z]/i.test(value) && /&lt;(?:p|div|br|ul|ol|li|h[1-6]|strong|em|span)\b/i.test(value)) {
    return (
      DOMPurify.sanitize(value, { ALLOWED_TAGS: [], RETURN_DOM_FRAGMENT: true }).textContent || ""
    );
  }
  return value;
}

export function descriptionToPlainText(value: string | null) {
  if (!value || !DOMPurify.isSupported) return "";
  const fragment = DOMPurify.sanitize(editorContent(value), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ["p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre"],
    ALLOWED_ATTR: [],
  });
  for (const block of fragment.querySelectorAll("*")) {
    if (block.tagName === "LI") block.prepend("• ");
    block.after("\n");
  }
  return (fragment.textContent ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Preserve lists and links in the detail view without accepting scripts, images, styles or events.
export function safeRequestDescription(value: string | null) {
  if (!value || !DOMPurify.isSupported) return "";
  return DOMPurify.sanitize(editorContent(value), {
    ALLOWED_TAGS: [
      "p",
      "div",
      "br",
      "ul",
      "ol",
      "li",
      "a",
      "strong",
      "b",
      "em",
      "i",
      "u",
      "s",
      "blockquote",
      "code",
      "pre",
      "h2",
      "h3",
    ],
    ALLOWED_ATTR: ["href"],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:https?:\/\/|mailto:|tel:)/i,
  });
}

export function isPortalRequest(task: Task, clientId?: string | null) {
  return Boolean(
    clientId &&
    task.client_id === clientId &&
    task.client_document_request &&
    task.client_portal_visible &&
    !task.deleted_at &&
    !task.completed_at &&
    task.status !== "done",
  );
}

export function isPendingRequest(task: Task, clientId?: string | null) {
  return isPortalRequest(task, clientId) && !task.client_document_submitted_at;
}

export function hasResponseFile(
  files: { uploaded_by: string | null; created_at: string }[],
  userId: string,
  requestedAt?: string | null,
) {
  return files.some(
    (file) =>
      file.uploaded_by === userId &&
      (!requestedAt || Date.parse(file.created_at) >= Date.parse(requestedAt)),
  );
}
