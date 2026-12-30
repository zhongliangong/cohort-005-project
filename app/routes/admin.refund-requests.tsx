import { useEffect, useState } from "react";
import { Link, data, isRouteErrorResponse, useFetcher } from "react-router";
import { toast } from "sonner";
import { z } from "zod";
import { count, desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { AlertTriangle } from "lucide-react";
import type { Route } from "./+types/admin.refund-requests";
import { db } from "~/db";
import {
  RefundRequestStatus,
  RefundStatus,
  coupons,
  courses,
  purchases,
  refundRequests,
  users,
} from "~/db/schema";
import { requireAdmin } from "~/lib/access.server";
import {
  buildRefundApprovedEmail,
  buildRefundDeclinedEmail,
} from "~/lib/refund-requests";
import {
  recordRefundOutcome,
  reviewRefundRequest,
} from "~/lib/refund-requests.server";
import { formatPrice } from "~/lib/utils";
import { parseFormData } from "~/lib/validation";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Textarea } from "~/components/ui/textarea";
import { RefundStatusBadge } from "~/components/refund-status-badge";

const reviewSchema = z.discriminatedUnion("intent", [
  z.object({
    intent: z.literal("approve"),
    requestId: z.coerce.number().int().positive(),
  }),
  z.object({
    intent: z.literal("decline"),
    requestId: z.coerce.number().int().positive(),
    declineReason: z
      .string()
      .trim()
      .min(10, "Tell the buyer a little more about why.")
      .max(1000, "Please keep the reason under 1000 characters."),
  }),
  z.object({
    intent: z.literal("mark-sent"),
    requestId: z.coerce.number().int().positive(),
  }),
  z.object({
    intent: z.literal("mark-failed"),
    requestId: z.coerce.number().int().positive(),
  }),
]);

export function meta() {
  return [
    { title: "Refund Requests — Cadence" },
    { name: "description", content: "Approve or decline Refund Requests" },
  ];
}

function isWaitingForMoney(row: {
  status: RefundRequestStatus;
  refundStatus: RefundStatus | null;
}) {
  return (
    row.status === RefundRequestStatus.Approved &&
    row.refundStatus !== RefundStatus.Issued
  );
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request);

  const reviewers = alias(users, "reviewers");

  const requests = db
    .select({
      id: refundRequests.id,
      status: refundRequests.status,
      refundStatus: refundRequests.refundStatus,
      reason: refundRequests.reason,
      declineReason: refundRequests.declineReason,
      requestedAt: refundRequests.requestedAt,
      resolvedAt: refundRequests.resolvedAt,
      reviewerName: reviewers.name,
      buyerName: users.name,
      buyerEmail: users.email,
      courseTitle: courses.title,
      amountPaid: purchases.amountPaid,
      purchasedAt: purchases.createdAt,
      // Only a Team Purchase has Seats.
      seats: count(coupons.id),
    })
    .from(refundRequests)
    .innerJoin(purchases, eq(refundRequests.purchaseId, purchases.id))
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .innerJoin(users, eq(purchases.userId, users.id))
    .leftJoin(coupons, eq(coupons.purchaseId, purchases.id))
    .leftJoin(reviewers, eq(refundRequests.resolvedByUserId, reviewers.id))
    .groupBy(refundRequests.id)
    .orderBy(desc(refundRequests.requestedAt))
    .all();

  return {
    // Whoever has waited longest comes first.
    open: requests
      .filter((row) => row.status === RefundRequestStatus.Requested)
      .reverse(),
    toSend: requests.filter(isWaitingForMoney).reverse(),
    finished: requests.filter(
      (row) =>
        row.status !== RefundRequestStatus.Requested && !isWaitingForMoney(row)
    ),
  };
}

export async function action({ request }: Route.ActionArgs) {
  const { userId } = await requireAdmin(request);
  const parsed = parseFormData(await request.formData(), reviewSchema);

  if (!parsed.success) {
    return data(
      { error: Object.values(parsed.errors)[0] ?? "Invalid input." },
      { status: 400 }
    );
  }

  const review = parsed.data;

  if (review.intent === "mark-sent" || review.intent === "mark-failed") {
    const sent = review.intent === "mark-sent";
    recordRefundOutcome(
      review.requestId,
      sent ? RefundStatus.Issued : RefundStatus.Failed
    );
    return {
      message: sent ? "Refund marked as sent." : "Refund marked as failed.",
    };
  }

  const { purchase, course, buyer, kind, keepsAccess } = reviewRefundRequest(
    review.requestId,
    userId,
    review.intent === "approve"
      ? { outcome: "approve" }
      : { outcome: "decline", reason: review.declineReason }
  );

  const recipient = {
    buyerName: buyer.name,
    buyerEmail: buyer.email,
    courseTitle: course.title,
    kind,
  };
  const email =
    review.intent === "approve"
      ? buildRefundApprovedEmail({
          ...recipient,
          amountRefunded: purchase.amountPaid,
          keepsAccess,
        })
      : buildRefundDeclinedEmail({
          ...recipient,
          declineReason: review.declineReason,
        });

  // There is no mail transport wired up yet, so the message goes to the server
  // log.
  console.log(
    `[email] to=${email.to} subject=${email.subject}\n${email.body}`
  );

  return {
    message:
      review.intent === "approve"
        ? `Approved. Now send ${formatPrice(purchase.amountPaid)} to ${buyer.name}.`
        : "Refund Request declined.",
  };
}

type ReviewFetcher = ReturnType<typeof useFetcher<typeof action>>;
type OpenRequest = Route.ComponentProps["loaderData"]["open"][number];

function RequestDetails({ request }: { request: OpenRequest }) {
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">{request.courseTitle}</h3>
          <p className="text-sm text-muted-foreground">
            {request.buyerName} · {request.buyerEmail}
          </p>
        </div>
        <RefundStatusBadge
          status={request.status}
          refundStatus={request.refundStatus}
        />
      </div>
      <p className="text-sm text-muted-foreground">
        {formatPrice(request.amountPaid)}
        {request.seats > 0 &&
          ` for ${request.seats} team ${request.seats === 1 ? "seat" : "seats"}`}
        {" · bought "}
        {new Date(request.purchasedAt).toLocaleDateString()}
        {" · requested "}
        {new Date(request.requestedAt).toLocaleDateString()}
      </p>
      <p className="text-sm">{request.reason}</p>
    </>
  );
}

function OpenRequestCard({
  request,
  fetcher,
}: {
  request: OpenRequest;
  fetcher: ReviewFetcher;
}) {
  const [step, setStep] = useState<"idle" | "approve" | "decline">("idle");
  const isSubmitting = fetcher.state !== "idle";

  return (
    <Card>
      <CardContent className="space-y-3">
        <RequestDetails request={request} />

        {step === "idle" ? (
          <div className="flex gap-2">
            <Button size="sm" onClick={() => setStep("approve")}>
              Approve
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setStep("decline")}
            >
              Decline
            </Button>
          </div>
        ) : (
          <fetcher.Form method="post" className="space-y-3 border-t pt-3">
            <input type="hidden" name="intent" value={step} />
            <input type="hidden" name="requestId" value={request.id} />
            {step === "approve" ? (
              <p className="text-sm">
                {request.seats > 0
                  ? "This voids every seat from the purchase."
                  : "This ends the buyer's access to the course, unless they also have a team seat on it."}{" "}
                Cadence does not send the money: you need to pay{" "}
                {formatPrice(request.amountPaid)} back to the buyer yourself,
                then mark it as sent here.
              </p>
            ) : (
              <Textarea
                name="declineReason"
                rows={3}
                required
                aria-label="Why are you declining this request?"
                placeholder="Why are you declining? The buyer will see this."
              />
            )}
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={isSubmitting}>
                {isSubmitting
                  ? "Saving..."
                  : step === "approve"
                    ? "Confirm approval"
                    : "Confirm decline"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setStep("idle")}
              >
                Back
              </Button>
            </div>
          </fetcher.Form>
        )}
      </CardContent>
    </Card>
  );
}

function RefundToSendCard({
  request,
  fetcher,
}: {
  request: OpenRequest;
  fetcher: ReviewFetcher;
}) {
  const [isConfirming, setIsConfirming] = useState(false);
  const isSubmitting = fetcher.state !== "idle";

  return (
    <Card>
      <CardContent className="space-y-3">
        <RequestDetails request={request} />
        <fetcher.Form method="post" className="space-y-3 border-t pt-3">
          <input type="hidden" name="requestId" value={request.id} />
          {isConfirming ? (
            <>
              <p className="text-sm">
                Have you sent {formatPrice(request.amountPaid)} to{" "}
                {request.buyerName}? You can&apos;t undo this.
              </p>
              <div className="flex gap-2">
                <Button
                  type="submit"
                  size="sm"
                  name="intent"
                  value="mark-sent"
                  disabled={isSubmitting}
                >
                  Yes, it was sent
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setIsConfirming(false)}
                >
                  Back
                </Button>
              </div>
            </>
          ) : (
            <div className="flex gap-2">
              <Button
                key="confirm"
                type="button"
                size="sm"
                onClick={() => setIsConfirming(true)}
              >
                Mark as sent
              </Button>
              {request.refundStatus !== RefundStatus.Failed && (
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  name="intent"
                  value="mark-failed"
                  disabled={isSubmitting}
                >
                  Mark as failed
                </Button>
              )}
            </div>
          )}
        </fetcher.Form>
      </CardContent>
    </Card>
  );
}

export default function AdminRefundRequests({
  loaderData,
}: Route.ComponentProps) {
  const { open, toSend, finished } = loaderData;
  // Held here, not in the card: a reviewed card leaves the list before it could
  // show its own message.
  const fetcher = useFetcher<typeof action>();

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if ("error" in fetcher.data) toast.error(fetcher.data.error);
    else toast.success(fetcher.data.message);
  }, [fetcher.state, fetcher.data]);

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Home
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Refund Requests</span>
      </nav>

      <div className="mb-8">
        <h1 className="text-3xl font-bold">Refund Requests</h1>
        <p className="mt-1 text-muted-foreground">
          Each decision is final. Approved refunds have to be paid outside
          Cadence.
        </p>
      </div>

      <div className="max-w-2xl space-y-8">
        <section>
          <h2 className="mb-4 text-lg font-semibold">
            Waiting for review ({open.length})
          </h2>
          {open.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No Refund Requests are waiting.
            </p>
          ) : (
            <div className="space-y-4">
              {open.map((request) => (
                <OpenRequestCard
                  key={request.id}
                  request={request}
                  fetcher={fetcher}
                />
              ))}
            </div>
          )}
        </section>

        {toSend.length > 0 && (
          <section>
            <h2 className="mb-4 text-lg font-semibold">
              Refunds to send ({toSend.length})
            </h2>
            <div className="space-y-4">
              {toSend.map((request) => (
                <RefundToSendCard
                  key={request.id}
                  request={request}
                  fetcher={fetcher}
                />
              ))}
            </div>
          </section>
        )}

        {finished.length > 0 && (
          <section>
            <h2 className="mb-4 text-lg font-semibold">Finished</h2>
            <div className="space-y-4">
              {finished.map((request) => (
                <Card key={request.id}>
                  <CardContent className="space-y-3">
                    <RequestDetails request={request} />
                    <div className="border-t pt-3 text-sm text-muted-foreground">
                      {request.declineReason && (
                        <p className="mb-1 text-foreground">
                          Declined because: {request.declineReason}
                        </p>
                      )}
                      <p>
                        Reviewed by {request.reviewerName ?? "Unknown"}
                        {request.resolvedAt &&
                          ` on ${new Date(request.resolvedAt).toLocaleDateString()}`}
                      </p>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading Refund Requests.";

  if (isRouteErrorResponse(error)) {
    title =
      error.status === 401
        ? "Sign in required"
        : error.status === 403
          ? "Access denied"
          : `Error ${error.status}`;
    message =
      typeof error.data === "string" ? error.data : error.statusText;
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">{title}</h1>
        <p className="mb-6 text-muted-foreground">{message}</p>
        <Link to="/">
          <Button>Go Home</Button>
        </Link>
      </div>
    </div>
  );
}
