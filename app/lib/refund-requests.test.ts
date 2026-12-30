import { describe, it, expect } from "vitest";
import {
  buildRefundApprovedEmail,
  buildRefundDeclinedEmail,
  buildRefundRequestEmail,
  findRefundBlocker,
  type RefundFacts,
} from "./refund-requests";

const PURCHASED = new Date(2026, 2, 1, 23, 0);
const NEXT_DAY = new Date(2026, 2, 2, 12, 0);

const individualUse = {
  kind: "individual" as const,
  secondsWatched: 0,
  completedLessons: 0,
  totalLessons: 10,
};

function facts(overrides: Partial<RefundFacts> = {}): RefundFacts {
  return {
    amountPaid: 7900,
    purchasedAt: PURCHASED.toISOString(),
    hasRefundRequest: false,
    use: individualUse,
    ...overrides,
  };
}

describe("findRefundBlocker", () => {
  it("allows a recent, barely used Purchase", () => {
    expect(findRefundBlocker(facts(), NEXT_DAY)).toBeNull();
  });

  it("allows only one Refund Request for each Purchase", () => {
    expect(findRefundBlocker(facts({ hasRefundRequest: true }), NEXT_DAY)).toBe(
      "already-requested"
    );
  });

  it("has nothing to refund on a free Purchase", () => {
    expect(findRefundBlocker(facts({ amountPaid: 0 }), NEXT_DAY)).toBe("free");
  });

  it("stays open to the end of the fourteenth day after the Purchase", () => {
    const lastMinute = new Date(2026, 2, 15, 23, 59);
    const nextMidnight = new Date(2026, 2, 16, 0, 0);
    expect(findRefundBlocker(facts(), lastMinute)).toBeNull();
    expect(findRefundBlocker(facts(), nextMidnight)).toBe("window-closed");
  });

  it("blocks an Individual Purchase at two hours watched", () => {
    const watched = (secondsWatched: number) =>
      facts({ use: { ...individualUse, secondsWatched } });
    expect(findRefundBlocker(watched(7199), NEXT_DAY)).toBeNull();
    expect(findRefundBlocker(watched(7200), NEXT_DAY)).toBe("watched-too-much");
  });

  it("blocks an Individual Purchase at half the lessons completed", () => {
    const completed = (completedLessons: number) =>
      facts({ use: { ...individualUse, completedLessons } });
    expect(findRefundBlocker(completed(4), NEXT_DAY)).toBeNull();
    expect(findRefundBlocker(completed(5), NEXT_DAY)).toBe(
      "completed-too-much"
    );
  });

  it("allows an Individual Purchase of a course with no lessons", () => {
    const use = { ...individualUse, totalLessons: 0 };
    expect(findRefundBlocker(facts({ use }), NEXT_DAY)).toBeNull();
  });

  it("blocks a Team Purchase once any Seat is claimed", () => {
    const claimed = (claimedSeats: number) =>
      facts({ use: { kind: "team", claimedSeats } });
    expect(findRefundBlocker(claimed(0), NEXT_DAY)).toBeNull();
    expect(findRefundBlocker(claimed(1), NEXT_DAY)).toBe("seat-claimed");
  });
});

describe("buildRefundRequestEmail", () => {
  it("quotes the amount paid", () => {
    const email = buildRefundRequestEmail({
      buyerName: "Ada",
      buyerEmail: "ada@example.com",
      courseTitle: "Design Systems",
      amountPaid: 15996,
    });
    expect(email.to).toBe("ada@example.com");
    expect(email.body).toContain("$159.96, the amount you paid");
  });
});

describe("the outcome emails", () => {
  const input = {
    buyerName: "Ada",
    buyerEmail: "ada@example.com",
    courseTitle: "Design Systems",
  };

  it("tells an approved Buyer the amount and what they lose", () => {
    const approved = (kind: "individual" | "team") =>
      buildRefundApprovedEmail({
        ...input,
        amountRefunded: 7900,
        kind,
        keepsAccess: false,
      }).body;
    expect(approved("individual")).toContain("$79.00");
    expect(approved("individual")).toContain("access to the course has ended");
    expect(approved("team")).toContain("seats from this purchase are now void");
  });

  it("does not say access has ended when a Seat still gives it", () => {
    const { body } = buildRefundApprovedEmail({
      ...input,
      amountRefunded: 7900,
      kind: "individual",
      keepsAccess: true,
    });
    expect(body).toContain("still have access");
    expect(body).not.toContain("has ended");
  });

  it("tells a declined Buyer why, and what they keep", () => {
    const declined = (kind: "individual" | "team") =>
      buildRefundDeclinedEmail({ ...input, declineReason: "Too late", kind })
        .body;
    expect(declined("individual")).toContain("The reason: Too late");
    expect(declined("individual")).toContain("still have access");
    expect(declined("team")).toContain("can be claimed again");
  });
});
