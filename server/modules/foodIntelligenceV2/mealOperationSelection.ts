/** Internal inactive structured operation validation. No source admission,
 * lexical interpretation, provider, public request contract or live selection.
 * Reuse the canonical MealOperation contract and validate the explicit choice
 * against its owner-scoped configured snapshot. */
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { FOOD_CONTRACT_LIMITS } from "./contracts";
import { foodMealOperationSchema } from "./schemas";

// Internal fixture selection, never a public request field or a live owner
// selection. The construction owns the detached, exact configured snapshot.
export const inactiveClarificationSelectionSchema = z.strictObject({
  mode: z.literal("bound-unmeasured-affirmation"),
  ownerUserId: z.number().int().positive(),
  sourceTextSha256: z.string().length(64),
  timeZone: z.string().min(1).max(80),
  selectedAtUtc: z.string().min(1).max(40),
  expiresAtUtc: z.string().min(1).max(40),
  operation: z.strictObject({
    action: z.literal("add_items_to_meal"),
    targetMeal: z.string().min(1).max(80),
    date: z.string().min(1).max(10),
  }),
  scheduleRevision: z.string().min(1).max(FOOD_CONTRACT_LIMITS.shortText),
  schedule: z.strictObject({
    ownerUserId: z.number().int().positive(),
    revision: z.string().min(1).max(FOOD_CONTRACT_LIMITS.shortText),
    entries: z.array(z.strictObject({
      mealLabel: z.string().min(1).max(80), enabled: z.boolean(),
    })).min(1).max(FOOD_CONTRACT_LIMITS.collection),
  }),
}).superRefine((selection, ctx) => {
  const reject = (path: string[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  if (selection.schedule.ownerUserId !== selection.ownerUserId ||
      selection.scheduleRevision !== selection.schedule.revision ||
      selection.scheduleRevision !== selection.scheduleRevision.trim()) {
    reject(["schedule"], "Explicit operation requires the same owner's exact schedule revision");
  }
  // The canonical MealOperation validator owns the date/action/label fields.
  // Structural normalization must not substitute the explicit choice.
  const operation = foodMealOperationSchema.safeParse(selection.operation);
  if (!operation.success || !isDeepStrictEqual(operation.data, selection.operation))
    reject(["operation"], "Explicit operation requires exact canonical fields");
  // An explicit selection never chooses among configurations, or falls back
  // to a probable label. The snapshot must attest exactly one enabled entry.
  const matching = selection.schedule.entries.filter(entry => entry.mealLabel === selection.operation.targetMeal);
  if (matching.length !== 1 || !matching[0].enabled)
    reject(["schedule", "entries"], "Explicit operation requires a unique enabled exact label");
});
export type InactiveNativeWebClarificationSelection = z.infer<typeof inactiveClarificationSelectionSchema>;

