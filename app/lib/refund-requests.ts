import { formatPrice } from "./utils";

export const REFUND_WINDOW_DAYS = 14;
export const REFUND_WATCH_LIMIT_SECONDS = 2 * 60 * 60;
export const REFUND_COMPLETION_LIMIT = 0.5;

export type RefundFacts = {
  amountPaid: number;
  purchasedAt: string;
  hasRefundRequest: boolean;
  use:
    | {
        kind: "individual";
        secondsWatched: number;
        completedLessons: number;
        totalLessons: number;
      }
    | { kind: "team"; claimedSeats: number };
};

export type RefundBlocker =
  | "already-requested"
  | "free"
  | "window-closed"
  | "watched-too-much"
  | "completed-too-much"
  | "seat-claimed";

export const REFUND_BLOCKER_MESSAGES: Record<RefundBlocker, string> = {
  "already-requested":
    "You have already made a Refund Request for this purchase.",
  free: "This purchase was free, so there is nothing to refund.",
  "window-closed": `The ${REFUND_WINDOW_DAYS}-day refund window has closed.`,
  "watched-too-much":
    "You have watched too much of this course to request a refund.",
  "completed-too-much":
    "You have completed too much of this course to request a refund.",
  "seat-claimed":
    "A seat from this purchase has been claimed, so it cannot be refunded.",
};

// The window is counted in whole days, not hours — someone who buys at 23:00
// still gets the whole of their last day.
function calendarDay(when: Date): string {
  const month = String(when.getMonth() + 1).padStart(2, "0");
  const day = String(when.getDate()).padStart(2, "0");
  return `${when.getFullYear()}-${month}-${day}`;
}

/** Why this Purchase cannot have a Refund Request, or null if it can. */
export function findRefundBlocker(
  facts: RefundFacts,
  now: Date
): RefundBlocker | null {
  if (facts.hasRefundRequest) return "already-requested";
  if (facts.amountPaid <= 0) return "free";

  const deadline = new Date(facts.purchasedAt);
  deadline.setDate(deadline.getDate() + REFUND_WINDOW_DAYS);
  if (calendarDay(now) > calendarDay(deadline)) return "window-closed";

  // The Buyer's own viewing says nothing about whether the Seats were used, so
  // a Team Purchase is judged only on its Seats.
  if (facts.use.kind === "team") {
    return facts.use.claimedSeats > 0 ? "seat-claimed" : null;
  }

  const { secondsWatched, completedLessons, totalLessons } = facts.use;
  if (secondsWatched >= REFUND_WATCH_LIMIT_SECONDS) return "watched-too-much";
  if (
    totalLessons > 0 &&
    completedLessons / totalLessons >= REFUND_COMPLETION_LIMIT
  ) {
    return "completed-too-much";
  }

  return null;
}

export function buildRefundRequestEmail(input: {
  buyerName: string;
  buyerEmail: string;
  courseTitle: string;
  amountPaid: number;
}) {
  return {
    to: input.buyerEmail,
    subject: `Refund Request received — ${input.courseTitle}`,
    body: [
      `Hi ${input.buyerName},`,
      "",
      `We have your Refund Request for "${input.courseTitle}".`,
      `If it is approved, we will refund ${formatPrice(input.amountPaid)}, the amount you paid.`,
      "",
      "Our team reviews every Refund Request by hand. You do not need to do anything else — we will email you again when it has been reviewed.",
      "",
      "— The Cadence team",
    ].join("\n"),
  };
}

export function buildRefundApprovedEmail(input: {
  buyerName: string;
  buyerEmail: string;
  courseTitle: string;
  amountRefunded: number;
  kind: "individual" | "team";
  /** They also hold a Seat on the same course. */
  keepsAccess: boolean;
}) {
  return {
    to: input.buyerEmail,
    subject: `Refund approved — ${input.courseTitle}`,
    body: [
      `Hi ${input.buyerName},`,
      "",
      `We have approved your Refund Request for "${input.courseTitle}".`,
      `We will send you ${formatPrice(input.amountRefunded)}, the full amount you paid. You can follow the refund on your settings page.`,
      "",
      input.kind === "team"
        ? "The seats from this purchase are now void, and their coupons no longer work."
        : input.keepsAccess
          ? "You still have access to the course through your team seat."
          : "Your access to the course has ended. We have kept your progress in case you come back.",
      "",
      "— The Cadence team",
    ].join("\n"),
  };
}

export function buildRefundDeclinedEmail(input: {
  buyerName: string;
  buyerEmail: string;
  courseTitle: string;
  declineReason: string;
  kind: "individual" | "team";
}) {
  return {
    to: input.buyerEmail,
    subject: `Refund Request declined — ${input.courseTitle}`,
    body: [
      `Hi ${input.buyerName},`,
      "",
      `We have declined your Refund Request for "${input.courseTitle}".`,
      "",
      `The reason: ${input.declineReason}`,
      "",
      input.kind === "team"
        ? "This decision is final. The seats from this purchase can be claimed again."
        : "This decision is final. You still have access to the course.",
      "",
      "— The Cadence team",
    ].join("\n"),
  };
}
