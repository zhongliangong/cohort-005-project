import { data } from "react-router";
import { and, count, desc, eq, inArray, notExists, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  coupons,
  courses,
  enrollments,
  lessonProgress,
  lessons,
  modules,
  purchases,
  refundRequests,
  users,
  videoWatchEvents,
  LessonProgressStatus,
  RefundRequestStatus,
} from "~/db/schema";
import {
  findRefundBlocker,
  type RefundBlocker,
  type RefundFacts,
} from "~/lib/refund-requests";

type Purchase = typeof purchases.$inferSelect;

export function findRefundRequest(purchaseId: number) {
  return db
    .select()
    .from(refundRequests)
    .where(eq(refundRequests.purchaseId, purchaseId))
    .get();
}

/** The Buyer's latest Purchase of this course for themselves, not for a team. */
export function findIndividualPurchase(userId: number, courseId: number) {
  return db
    .select()
    .from(purchases)
    .where(
      and(
        eq(purchases.userId, userId),
        eq(purchases.courseId, courseId),
        notExists(
          db
            .select({ id: coupons.id })
            .from(coupons)
            .where(eq(coupons.purchaseId, purchases.id))
        )
      )
    )
    .orderBy(desc(purchases.createdAt), desc(purchases.id))
    .get();
}

// Counts everything the Buyer has ever done on the course, including before
// this Purchase. Otherwise someone could work through a course by repeatedly
// buying and refunding it.
function getIndividualUse(purchase: Purchase): RefundFacts["use"] {
  const lessonIds = db
    .select({ id: lessons.id })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(modules.courseId, purchase.courseId))
    .all()
    .map((lesson) => lesson.id);

  const completed = db
    .select({ total: count() })
    .from(lessonProgress)
    .where(
      and(
        eq(lessonProgress.userId, purchase.userId),
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        inArray(lessonProgress.lessonId, lessonIds)
      )
    )
    .get();

  const furthestPerLesson = db
    .select({
      furthest: sql<number>`max(${videoWatchEvents.positionSeconds})`,
    })
    .from(videoWatchEvents)
    .where(
      and(
        eq(videoWatchEvents.userId, purchase.userId),
        inArray(videoWatchEvents.lessonId, lessonIds)
      )
    )
    .groupBy(videoWatchEvents.lessonId)
    .all();

  return {
    kind: "individual",
    secondsWatched: furthestPerLesson.reduce(
      (total, row) => total + row.furthest,
      0
    ),
    completedLessons: completed?.total ?? 0,
    totalLessons: lessonIds.length,
  };
}

export function getRefundBlocker(purchase: Purchase): RefundBlocker | null {
  const seats = db
    .select({ redeemedByUserId: coupons.redeemedByUserId })
    .from(coupons)
    .where(eq(coupons.purchaseId, purchase.id))
    .all();

  return findRefundBlocker(
    {
      amountPaid: purchase.amountPaid,
      purchasedAt: purchase.createdAt,
      hasRefundRequest: findRefundRequest(purchase.id) !== undefined,
      use:
        seats.length > 0
          ? {
              kind: "team",
              claimedSeats: seats.filter(
                (seat) => seat.redeemedByUserId !== null
              ).length,
            }
          : getIndividualUse(purchase),
    },
    new Date()
  );
}

/**
 * Seats are frozen while a Refund Request on their Purchase is open, and void
 * once it is approved. Null means they can be claimed.
 */
export function getSeatHold(purchaseId: number): "frozen" | "void" | null {
  switch (findRefundRequest(purchaseId)?.status) {
    case RefundRequestStatus.Requested:
      return "frozen";
    case RefundRequestStatus.Approved:
      return "void";
    default:
      return null;
  }
}

/** For a query on purchases: leaves out the ones that were refunded. */
export function notRefunded() {
  return notExists(
    db
      .select({ id: refundRequests.id })
      .from(refundRequests)
      .where(
        and(
          eq(refundRequests.purchaseId, purchases.id),
          eq(refundRequests.status, RefundRequestStatus.Approved)
        )
      )
  );
}

export type RefundDecision =
  | { outcome: "approve" }
  | { outcome: "decline"; reason: string };

/**
 * Settles an open Refund Request. Approving ends the Buyer's enrollment, or
 * voids the Seats of a Team Purchase (see getSeatHold). It does not move money:
 * there is no payment provider, so someone has to send the Refund.
 */
export function reviewRefundRequest(
  requestId: number,
  reviewerId: number,
  decision: RefundDecision
) {
  return db.transaction((tx) => {
    const found = tx
      .select({
        request: refundRequests,
        purchase: purchases,
        course: courses,
        buyer: users,
      })
      .from(refundRequests)
      .innerJoin(purchases, eq(refundRequests.purchaseId, purchases.id))
      .innerJoin(courses, eq(purchases.courseId, courses.id))
      .innerJoin(users, eq(purchases.userId, users.id))
      .where(eq(refundRequests.id, requestId))
      .get();

    if (!found) {
      throw data("Refund Request not found.", { status: 404 });
    }

    const { request, purchase, course, buyer } = found;

    if (request.status !== RefundRequestStatus.Requested) {
      throw data("This Refund Request has already been reviewed.", {
        status: 409,
      });
    }

    const seat = tx
      .select({ id: coupons.id })
      .from(coupons)
      .where(eq(coupons.purchaseId, purchase.id))
      .get();
    const kind: RefundFacts["use"]["kind"] = seat ? "team" : "individual";

    const approved = decision.outcome === "approve";

    tx.update(refundRequests)
      .set({
        status: approved
          ? RefundRequestStatus.Approved
          : RefundRequestStatus.Declined,
        amountRefunded: approved ? purchase.amountPaid : null,
        declineReason: approved ? null : decision.reason,
        resolvedAt: new Date().toISOString(),
        resolvedByUserId: reviewerId,
      })
      .where(eq(refundRequests.id, request.id))
      .run();

    if (approved && kind === "individual") {
      tx.delete(enrollments)
        .where(
          and(
            eq(enrollments.userId, purchase.userId),
            eq(enrollments.courseId, purchase.courseId)
          )
        )
        .run();
    }

    return { purchase, course, buyer, kind };
  });
}
