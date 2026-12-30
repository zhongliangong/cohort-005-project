import { and, count, desc, eq, inArray, notExists, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  coupons,
  lessonProgress,
  lessons,
  modules,
  purchases,
  refundRequests,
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

/** Seats are frozen while a Refund Request on their Purchase is open. */
export function areSeatsFrozen(purchaseId: number): boolean {
  return (
    findRefundRequest(purchaseId)?.status === RefundRequestStatus.Requested
  );
}
