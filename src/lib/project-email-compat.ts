import type { Database } from "@/integrations/supabase/types";

type TaskInsert = Database["public"]["Tables"]["tasks"]["Insert"];
type SchemaError = { code: string; message: string };

export function missingProjectEmailColumn(error: SchemaError | null) {
  return (
    error?.code === "PGRST204" &&
    error.message ===
      "Could not find the 'project_email_ready' column of 'tasks' in the schema cache"
  );
}

export async function insertTaskDraft<E extends SchemaError>(
  row: Omit<TaskInsert, "project_email_ready"> & { id: string },
  insert: (row: TaskInsert) => PromiseLike<{ error: E | null }>,
) {
  const { error } = await insert({ ...row, project_email_ready: false });
  if (!missingProjectEmailColumn(error)) return { error, legacySchema: false };

  // PGRST204 rejects the payload before executing the INSERT. Only this exact
  // rejection is safe to retry. Keep the same UUID and all other fields.
  const retry = await insert(row);
  return { error: retry.error, legacySchema: true };
}
