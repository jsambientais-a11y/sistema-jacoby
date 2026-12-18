import { useQuery } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import {
  indexPublishedRates,
  type PublishedMovement,
  type PublishedRate,
  type PublishedCharge,
} from "@/lib/waste-residue-report";

type Named = { name: string } | null;
type Cycle = {
  period_start: string;
  bulletin_number: number | null;
  branch_id: string | null;
  client_branches: Named;
};
type PricedMovement = PublishedMovement & {
  branch_id: string | null;
  occurred_on: string;
  weight_kg: number;
  service_order: string | null;
  placed_quantity: number;
  waste_residues: Named;
  billing_v2_cycles: Pick<Cycle, "client_branches">;
};
type Rental = {
  id: string;
  quantity: number;
  monthly_rental_rate: number;
  waste_residue_id: string | null;
  branch_id: string | null;
  client_branches: Named;
  waste_residues: Named;
  billing_v2_cycles: Pick<Cycle, "period_start" | "bulletin_number">;
};
type Service = {
  id: string;
  quantity: number;
  amount: number;
  waste_services: Named;
  billing_v2_cycles: Cycle;
};

async function pages<T>(
  load: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
) {
  const rows: T[] = [];
  for (let start = 0; ; start += 500) {
    const { data, error } = await load(start, start + 499);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < 500) return rows;
  }
}

// Use the signed-in client's existing RLS access to published records. The
// operational RPCs can also include unpublished movements, which have no price here.
export function useWasteReportValues(clientId: string | null) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["waste-report-values", user?.id, clientId],
    enabled: !!user && !!clientId,
    queryFn: async () => {
      // These tables are absent from the generated Database types.
      const db: SupabaseClient = supabase;
      const [movements, rates, rentals, services] = await Promise.all([
        pages<PricedMovement>((start, end) =>
          db
            .from("billing_v2_movements")
            .select(
              "id,removed_quantity,treatment_rate,exchange_rate,branch_id,occurred_on,weight_kg,service_order,placed_quantity,waste_residues(name),billing_v2_cycles!inner(client_id,client_branches(name))",
            )
            .eq("confirmed", true)
            .eq("billing_v2_cycles.client_id", clientId)
            .eq("billing_v2_cycles.status", "closed")
            .eq("billing_v2_cycles.client_portal_visible", true)
            .eq("billing_v2_cycles.is_demo", false)
            .order("id")
            .range(start, end)
            .overrideTypes<PricedMovement[], { merge: false }>(),
        ),
        pages<PublishedRate>((start, end) =>
          db
            .from("waste_billing_rates")
            .select(
              "report_id,waste_residue_id,treatment_rate,exchange_rate,excluded,waste_reports!inner(client_id)",
            )
            .eq("waste_reports.client_id", clientId)
            .eq("waste_reports.status", "published")
            .order("id")
            .range(start, end),
        ),
        pages<Rental>((start, end) =>
          db
            .from("billing_v2_placements")
            .select(
              "id,quantity,monthly_rental_rate,waste_residue_id,branch_id,client_branches(name),waste_residues(name),billing_v2_cycles!inner(client_id,period_start,bulletin_number)",
            )
            .eq("client_id", clientId)
            .eq("billing_v2_cycles.client_id", clientId)
            .eq("billing_v2_cycles.status", "closed")
            .eq("billing_v2_cycles.client_portal_visible", true)
            .eq("billing_v2_cycles.is_demo", false)
            .order("id")
            .range(start, end)
            .overrideTypes<Rental[], { merge: false }>(),
        ),
        pages<Service>((start, end) =>
          db
            .from("billing_v2_cycle_services")
            .select(
              "id,quantity,amount,waste_services(name),billing_v2_cycles!inner(client_id,period_start,bulletin_number,branch_id,client_branches(name))",
            )
            .eq("billing_v2_cycles.client_id", clientId)
            .eq("billing_v2_cycles.status", "closed")
            .eq("billing_v2_cycles.client_portal_visible", true)
            .eq("billing_v2_cycles.is_demo", false)
            .order("id")
            .range(start, end)
            .overrideTypes<Service[], { merge: false }>(),
        ),
      ]);
      const charges: PublishedCharge[] = [
        ...rentals.map((item) => ({
          kind: "rental" as const,
          id: item.id,
          quantity: item.quantity,
          monthly_rental_rate: item.monthly_rental_rate,
          period_start: item.billing_v2_cycles.period_start,
          bulletin_number: item.billing_v2_cycles.bulletin_number,
          branch_id: item.branch_id,
          branch_name: item.client_branches?.name ?? null,
          waste_residue_id: item.waste_residue_id,
          residue_name: item.waste_residues?.name ?? null,
        })),
        ...services.map((item) => ({
          kind: "services" as const,
          id: item.id,
          quantity: item.quantity,
          amount: item.amount,
          period_start: item.billing_v2_cycles.period_start,
          bulletin_number: item.billing_v2_cycles.bulletin_number,
          branch_id: item.billing_v2_cycles.branch_id,
          branch_name: item.billing_v2_cycles.client_branches?.name ?? null,
          service_name: item.waste_services?.name ?? null,
        })),
      ];
      // jacoby_client_confirmed_movements joins branches with an inner join.
      // Backfill only visible, closed movements with no branch of their own.
      const withoutBranch = movements
        .filter((move) => move.branch_id === null)
        .map((move) => ({
          id: move.id,
          occurred_on: move.occurred_on,
          weight_kg: Number(move.weight_kg),
          service_order: move.service_order,
          placed_quantity: Number(move.placed_quantity),
          removed_quantity: Number(move.removed_quantity),
          branch_name: move.billing_v2_cycles.client_branches?.name || "Matriz",
          residue_name: move.waste_residues?.name ?? null,
          removed_equipment: null,
          placed_equipment: null,
          observation: null,
          attachments: [],
        }));
      return { ...indexPublishedRates(movements, rates, charges), withoutBranch };
    },
  });
}
