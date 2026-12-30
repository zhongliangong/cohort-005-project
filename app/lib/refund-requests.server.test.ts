import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "~/db/schema";
import {
  LessonProgressStatus,
  RefundRequestStatus,
  RefundStatus,
} from "~/db/schema";
import { createTestDb, seedBaseData } from "~/test/setup";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("~/db", () => ({
  get db() {
    return holder.db;
  },
}));

import {
  findIndividualPurchase,
  findRefundRequest,
  getRefundBlocker,
  getSeatHold,
  recordRefundOutcome,
  reviewRefundRequest,
} from "./refund-requests.server";

let db: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

beforeEach(() => {
  db = createTestDb();
  holder.db = db;
  base = seedBaseData(db);
});

function buy(amountPaid = 7900) {
  return db
    .insert(schema.purchases)
    .values({ userId: base.user.id, courseId: base.course.id, amountPaid })
    .returning()
    .get();
}

function enroll() {
  db.insert(schema.enrollments)
    .values({ userId: base.user.id, courseId: base.course.id })
    .run();
}

/** Seats on a Purchase, the first claimed by `claimedBy` if given. */
function addSeats(purchaseId: number, seats: number, claimedBy?: number) {
  const team = db.insert(schema.teams).values({}).returning().get();
  for (let i = 0; i < seats; i++) {
    const claimed = i === 0 && claimedBy !== undefined;
    db.insert(schema.coupons)
      .values({
        teamId: team.id,
        courseId: base.course.id,
        purchaseId,
        code: `SEAT-${purchaseId}-${i}`,
        redeemedByUserId: claimed ? claimedBy : null,
        redeemedAt: claimed ? new Date().toISOString() : null,
      })
      .run();
  }
}

function request(purchaseId: number) {
  return db
    .insert(schema.refundRequests)
    .values({ purchaseId, reason: "Not what I expected" })
    .returning()
    .get();
}

function isEnrolled() {
  return (
    db
      .select()
      .from(schema.enrollments)
      .where(eq(schema.enrollments.userId, base.user.id))
      .all().length > 0
  );
}

const approve = (id: number) =>
  reviewRefundRequest(id, base.instructor.id, { outcome: "approve" });
const decline = (id: number) =>
  reviewRefundRequest(id, base.instructor.id, {
    outcome: "decline",
    reason: "Outside our policy",
  });

/** The status of the response a function throws. */
function thrownStatus(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof Object && "init" in error) {
      return (error.init as ResponseInit).status;
    }
    throw error;
  }
  return null;
}

describe("approving a Refund Request", () => {
  it("ends an Individual Purchase's enrollment and keeps the progress", () => {
    const purchase = buy();
    enroll();
    const module = db
      .insert(schema.modules)
      .values({ courseId: base.course.id, title: "Basics", position: 1 })
      .returning()
      .get();
    const lesson = db
      .insert(schema.lessons)
      .values({ moduleId: module.id, title: "One", position: 1 })
      .returning()
      .get();
    db.insert(schema.lessonProgress)
      .values({
        userId: base.user.id,
        lessonId: lesson.id,
        status: LessonProgressStatus.Completed,
      })
      .run();

    approve(request(purchase.id).id);

    expect(isEnrolled()).toBe(false);
    expect(db.select().from(schema.lessonProgress).all()).toHaveLength(1);
    expect(findRefundRequest(purchase.id)).toMatchObject({
      status: RefundRequestStatus.Approved,
      amountRefunded: 7900,
      refundStatus: RefundStatus.Pending,
      resolvedByUserId: base.instructor.id,
    });
  });

  it("keeps the enrollment of a Buyer who also claimed a Seat", () => {
    const purchase = buy();
    addSeats(buy().id, 2, base.user.id);
    enroll();

    expect(approve(request(purchase.id).id).keepsAccess).toBe(true);
    expect(isEnrolled()).toBe(true);
  });

  it("voids a Team Purchase's Seats and leaves the Buyer's enrollment", () => {
    buy();
    enroll();
    const team = buy(31600);
    addSeats(team.id, 4);
    const { id } = request(team.id);
    expect(getSeatHold(team.id)).toBe("frozen");

    approve(id);

    expect(getSeatHold(team.id)).toBe("void");
    expect(isEnrolled()).toBe(true);
  });
});

describe("declining a Refund Request", () => {
  it("keeps everything, creates no Refund, and is final", () => {
    const purchase = buy();
    enroll();

    decline(request(purchase.id).id);

    expect(isEnrolled()).toBe(true);
    expect(findRefundRequest(purchase.id)).toMatchObject({
      status: RefundRequestStatus.Declined,
      declineReason: "Outside our policy",
      amountRefunded: null,
      refundStatus: null,
    });
    expect(getRefundBlocker(purchase)).toBe("already-requested");
  });

  it("lets a Team Purchase's Seats be claimed again", () => {
    const team = buy();
    addSeats(team.id, 2);
    decline(request(team.id).id);
    expect(getSeatHold(team.id)).toBeNull();
  });
});

it("reviews a Refund Request only once", () => {
  const { id } = request(buy().id);
  approve(id);
  expect(thrownStatus(() => decline(id))).toBe(409);
  expect(thrownStatus(() => approve(999))).toBe(404);
});

describe("recording whether the money was sent", () => {
  it("lets a Failed Refund be sent later, and an Issued one stay put", () => {
    const purchase = buy();
    const { id } = request(purchase.id);
    approve(id);

    recordRefundOutcome(id, RefundStatus.Failed);
    expect(findRefundRequest(purchase.id)).toMatchObject({
      status: RefundRequestStatus.Approved,
      refundStatus: RefundStatus.Failed,
    });

    recordRefundOutcome(id, RefundStatus.Issued);
    expect(findRefundRequest(purchase.id)?.refundStatus).toBe(
      RefundStatus.Issued
    );
    expect(
      thrownStatus(() => recordRefundOutcome(id, RefundStatus.Failed))
    ).toBe(409);
  });

  it("refuses when nothing was approved", () => {
    const open = request(buy().id);
    const declined = request(buy().id);
    decline(declined.id);
    for (const { id } of [open, declined]) {
      expect(
        thrownStatus(() => recordRefundOutcome(id, RefundStatus.Issued))
      ).toBe(409);
    }
  });
});

it("finds the Buyer's own Purchase even when a Team Purchase is newer", () => {
  const own = buy();
  addSeats(buy().id, 3);
  expect(findIndividualPurchase(base.user.id, base.course.id)?.id).toBe(own.id);
});
