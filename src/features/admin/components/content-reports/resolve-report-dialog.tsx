"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  ADMIN_NOTE_MAX,
  REPORT_OUTCOMES,
  removesContent,
  type ReportOutcome,
} from "@/features/safety/schemas/resolve-report.schema";
import { REPORT_OUTCOME_LABEL } from "@/features/safety/lib/report-labels";
import type { ContentReportTargetType } from "@/dal/content-report.dal";
import {
  ResolveReportError,
  useResolveReport,
} from "@/features/admin/hooks/use-resolve-report";

const REMOVAL_REASON_MIN = 10;
const REMOVAL_REASON_MAX = 1000;

export interface ResolveReportDialogProps {
  reportId: string;
  targetType: ContentReportTargetType;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type FieldName = "outcome" | "removalReason" | "adminNote";

function FieldError({
  field,
  message,
}: {
  field: FieldName;
  message?: string;
}) {
  if (!message) return null;
  return (
    <p data-field={field} role="alert" className="text-destructive text-sm">
      {message}
    </p>
  );
}

/**
 * Resolve a report (HOA-127, Req 3.5, 3.6). Removal outcomes are not offered
 * for a conversation, and the removal reason (shown to the owner) appears
 * only for outcomes that remove content.
 */
export function ResolveReportDialog({
  reportId,
  targetType,
  open,
  onOpenChange,
}: ResolveReportDialogProps) {
  const [outcome, setOutcome] = useState<ReportOutcome>("dismissed");
  const [removalReason, setRemovalReason] = useState("");
  const [adminNote, setAdminNote] = useState("");
  const [fieldError, setFieldError] = useState<{
    field: FieldName;
    message: string;
  } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const resolve = useResolveReport();

  const outcomes = REPORT_OUTCOMES.filter(
    (o) => !(targetType === "conversation" && removesContent(o)),
  );
  const needsReason = removesContent(outcome);
  const trimmedReason = removalReason.trim();
  const reasonInvalid =
    needsReason &&
    (trimmedReason.length < REMOVAL_REASON_MIN ||
      trimmedReason.length > REMOVAL_REASON_MAX);
  const noteTooLong = adminNote.trim().length > ADMIN_NOTE_MAX;

  const handleOpenChange = (next: boolean) => {
    if (!next && resolve.isPending) return;
    if (!next) {
      setOutcome("dismissed");
      setRemovalReason("");
      setAdminNote("");
      setFieldError(null);
      setFormError(null);
    }
    onOpenChange(next);
  };

  const handleSubmit = async () => {
    setFieldError(null);
    setFormError(null);
    try {
      await resolve.mutateAsync({
        reportId,
        outcome,
        ...(needsReason ? { removalReason: trimmedReason } : {}),
        ...(adminNote.trim() ? { adminNote: adminNote.trim() } : {}),
      });
      handleOpenChange(false);
    } catch (error) {
      if (error instanceof ResolveReportError) {
        if (error.status === 409) {
          setFormError(
            "Another admin already resolved this report. The page now shows its current state.",
          );
          return;
        }
        if (
          error.status === 400 &&
          (error.field === "outcome" ||
            error.field === "removalReason" ||
            error.field === "adminNote")
        ) {
          setFieldError({ field: error.field, message: error.message });
          return;
        }
        setFormError(error.message);
        return;
      }
      setFormError("Something went wrong. Please try again.");
    }
  };

  const errorFor = (field: FieldName) =>
    fieldError?.field === field ? fieldError.message : undefined;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Resolve report</DialogTitle>
          <DialogDescription>
            This resolves every open report on the same target.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="space-y-2" data-testid="resolve-outcome">
            <Label>Outcome</Label>
            <RadioGroup
              value={outcome}
              onValueChange={(v) => {
                setOutcome(v as ReportOutcome);
                setFieldError(null);
              }}
              disabled={resolve.isPending}
            >
              {outcomes.map((o) => (
                <div key={o} className="flex items-center gap-2">
                  <RadioGroupItem value={o} id={`outcome-${o}`} />
                  <Label htmlFor={`outcome-${o}`} className="font-normal">
                    {REPORT_OUTCOME_LABEL[o]}
                  </Label>
                </div>
              ))}
            </RadioGroup>
            <FieldError field="outcome" message={errorFor("outcome")} />
          </div>

          {needsReason && (
            <div className="space-y-2">
              <Label htmlFor="removal-reason">
                Reason shown to the owner{" "}
                <span className="text-destructive">*</span>
              </Label>
              <Textarea
                id="removal-reason"
                value={removalReason}
                onChange={(e) => {
                  setRemovalReason(e.target.value);
                  setFieldError(null);
                }}
                placeholder="Explain why this content was removed (10 to 1,000 characters). The owner will see this."
                className="min-h-[100px]"
                maxLength={REMOVAL_REASON_MAX}
                disabled={resolve.isPending}
              />
              <p className="text-muted-foreground text-xs">
                {removalReason.length}/{REMOVAL_REASON_MAX} characters
              </p>
              <FieldError
                field="removalReason"
                message={errorFor("removalReason")}
              />
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="admin-note">Internal note (optional)</Label>
            <Textarea
              id="admin-note"
              value={adminNote}
              onChange={(e) => {
                setAdminNote(e.target.value);
                setFieldError(null);
              }}
              placeholder="Only admins see this."
              className="min-h-[70px]"
              disabled={resolve.isPending}
            />
            <p className="text-muted-foreground text-xs">
              {adminNote.length}/{ADMIN_NOTE_MAX} characters
            </p>
            <FieldError field="adminNote" message={errorFor("adminNote")} />
          </div>

          {formError && (
            <Alert variant="destructive">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => handleOpenChange(false)}
            disabled={resolve.isPending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={handleSubmit}
            disabled={resolve.isPending || reasonInvalid || noteTooLong}
          >
            {resolve.isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Resolving...
              </>
            ) : (
              "Resolve report"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
