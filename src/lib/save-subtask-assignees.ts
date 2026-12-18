import { supabase } from "@/integrations/supabase/client";

export async function saveSubtaskAssignees(
  step: { id: string; assignee_id: string | null; assignee_ids: string[] | null },
  ids: string[],
) {
  // Compare the previous selection atomically. Never overwrite another editor's picks.
  let update = supabase.from("subtasks").update({ assignee_ids: ids }).eq("id", step.id);
  if (step.assignee_ids == null) {
    update = update.is("assignee_ids", null);
    update = step.assignee_id
      ? update.eq("assignee_id", step.assignee_id)
      : update.is("assignee_id", null);
  } else {
    update = update.filter("assignee_ids", "eq", "{" + step.assignee_ids.join(",") + "}");
  }
  const { data, error } = await update.select("assignee_id, assignee_ids").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data)
    throw new Error("A subtarefa mudou ou ficou indisponível. Reabra a tarefa para conferir.");
  return data;
}
