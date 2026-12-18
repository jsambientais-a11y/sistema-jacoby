export const REQUIRED_BILLING_COPY = "js.ambientais@gmail.com";
export function billingDeliveryState(
  deliveries: {
    cycle_id: string;
    residue_emission_id: string | null;
    status: string;
    recipient_email: string;
  }[],
  cycleId: string,
  emissionId: string | null,
  recipients: string[],
) {
  const sent = new Set(
    deliveries
      .filter(
        (row) =>
          row.cycle_id === cycleId &&
          row.residue_emission_id === emissionId &&
          row.status === "sent",
      )
      .map((row) => row.recipient_email.trim().toLowerCase()),
  );
  return {
    hasPriorSend: sent.size > 0,
    pending: recipients.filter((email) => !sent.has(email.trim().toLowerCase())),
  };
}
export function hasConfirmedBillingCopy(recipients: string[], copies: string[] | null) {
  if (copies === null || !recipients.length) return false;
  const copied = copies.some(
    (email) => typeof email === "string" && email.trim().toLowerCase() === REQUIRED_BILLING_COPY,
  );
  return recipients.every(
    (email) => email.trim().toLowerCase() === REQUIRED_BILLING_COPY || copied,
  );
}
