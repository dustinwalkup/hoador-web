import { z } from "zod";

import {
  contentReportReasonEnum,
  contentReportTargetEnum,
} from "@/db/schemas/safety.schema";

/** Longest report note (Req 1.3). Mobile copies this value. */
export const REPORT_NOTE_MAX = 1000;

/**
 * `POST /api/reports` body (HOA-127 task 4.3). The note is optional except for
 * "Something else" (`other`), where it must say something (Req 1.3). Every
 * failure names its field, so the app can place it (`details.field`).
 *
 * `targetId` is a uuid for content and a user id for a profile; the service
 * turns an id that can't exist into the same 404 as a missing target.
 */
export const createReportSchema = z
  .object({
    targetType: z.enum(contentReportTargetEnum.enumValues, {
      message: "Choose what you're reporting.",
    }),
    targetId: z
      .string()
      .trim()
      .min(1, "Choose what you're reporting.")
      .max(255),
    reason: z.enum(contentReportReasonEnum.enumValues, {
      message: "Choose a reason.",
    }),
    note: z
      .string()
      .max(
        REPORT_NOTE_MAX,
        `Please keep your note to ${REPORT_NOTE_MAX.toLocaleString("en-US")} characters.`,
      )
      .nullish(),
  })
  .superRefine((data, ctx) => {
    if (data.reason === "other" && !data.note?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["note"],
        message: "Please tell us what's wrong.",
      });
    }
  });

export type CreateReportInput = z.infer<typeof createReportSchema>;

/**
 * What `createReport` returns. The route sends `reportId` and `reportedUser`
 * (201, or 200 when `created` is false for an open duplicate, Req 1.8).
 */
export interface CreateReportResult {
  reportId: string;
  /** False when the reporter's open report on the target was returned. */
  created: boolean;
  /** `isBlocked`: the reporter already blocked them (Req 1.10). */
  reportedUser: { id: string; name: string; isBlocked: boolean };
}
