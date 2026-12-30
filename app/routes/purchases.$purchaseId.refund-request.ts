import { data, redirect } from "react-router";
import { z } from "zod";
import { eq } from "drizzle-orm";
import type { Route } from "./+types/purchases.$purchaseId.refund-request";
import { getCurrentUserId } from "~/lib/session";
import { db } from "~/db";
import { courses, purchases, refundRequests, users } from "~/db/schema";
import { parseFormData, parseParams } from "~/lib/validation";
import {
  REFUND_BLOCKER_MESSAGES,
  buildRefundRequestEmail,
} from "~/lib/refund-requests";
import { getRefundBlocker } from "~/lib/refund-requests.server";

const refundRequestParamsSchema = z.object({
  purchaseId: z.coerce.number().int().positive(),
});

const refundRequestSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(10, "Tell us a little more about why you want a refund.")
    .max(1000, "Please keep your reason under 1000 characters."),
});

export async function action({ params, request }: Route.ActionArgs) {
  const currentUserId = await getCurrentUserId(request);

  if (!currentUserId) {
    throw data("You must be logged in to request a refund.", { status: 401 });
  }

  const { purchaseId } = parseParams(params, refundRequestParamsSchema);
  const parsed = parseFormData(await request.formData(), refundRequestSchema);

  const found = db
    .select({ purchase: purchases, course: courses, buyer: users })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .innerJoin(users, eq(purchases.userId, users.id))
    .where(eq(purchases.id, purchaseId))
    .get();

  // Someone else's Purchase looks the same as one that does not exist.
  if (!found || found.purchase.userId !== currentUserId) {
    throw data("Purchase not found.", { status: 404 });
  }

  const { purchase, course, buyer } = found;

  // Nothing awaits between this check and the insert, so no Seat can be
  // claimed in between.
  const blocker = getRefundBlocker(purchase);

  if (blocker) {
    throw data(REFUND_BLOCKER_MESSAGES[blocker], {
      status: blocker === "already-requested" ? 409 : 403,
    });
  }

  if (!parsed.success) {
    return data({ errors: parsed.errors }, { status: 400 });
  }

  db.insert(refundRequests)
    .values({ purchaseId: purchase.id, reason: parsed.data.reason })
    .run();

  // There is no mail transport wired up yet, so the message goes to the server
  // log.
  const email = buildRefundRequestEmail({
    buyerName: buyer.name,
    buyerEmail: buyer.email,
    courseTitle: course.title,
    amountPaid: purchase.amountPaid,
  });

  console.log(
    `[email] to=${email.to} subject=${email.subject}\n${email.body}`
  );

  return redirect("/settings");
}
